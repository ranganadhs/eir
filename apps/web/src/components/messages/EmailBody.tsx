import { useEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";
import { ensureLocalApi } from "../../localApi";

/**
 * Nothing runs and nothing loads but inline styles and pictures Gmail serves through its own
 * proxy, so a sender cannot tell that the email was opened here.
 */
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: https://*.googleusercontent.com";

const page = (html: string) =>
  `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
  `<style>body{margin:0;padding:16px;display:flow-root;background:#fff;color:#222;` +
  `font:14px/1.5 Arial,Helvetica,sans-serif;overflow-wrap:break-word}img{max-width:100%;height:auto}</style>` +
  `<body>${html}</body>`;

/** A stranger's HTML email, shown as it was written, in a frame with no scripts. */
export function EmailBody({ html, title }: { readonly html: string; readonly title: string }) {
  const unwatch = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the frame's resize watch on unmount
  useEffect(() => () => unwatch.current?.(), []);
  const ready = (frame: HTMLIFrameElement) => {
    const document = frame.contentDocument;
    if (!document) return;
    const fit = () => {
      frame.style.height = `${document.body.offsetHeight + 2}px`;
    };
    unwatch.current?.();
    unwatch.current = observeResize(document.body, fit);
    fit();
    // Links open in the user's browser, never inside the frame.
    document.addEventListener("click", (event) => {
      const link = (event.target as Element).closest("a[href]");
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href") ?? "";
      if (/^(https?|mailto):/i.test(href)) void ensureLocalApi().shell.openExternal(href);
    });
  };
  return (
    <iframe
      title={title}
      className="w-full rounded-lg border bg-white"
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={page(html)}
      onLoad={(event) => ready(event.currentTarget)}
    />
  );
}
