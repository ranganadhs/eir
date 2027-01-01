import type { GoogleBrowserApp } from "@t3tools/contracts/desktopGoogle";

export const GOOGLE_PARTITION = "persist:eir-google";
export const GOOGLE_NOTIFICATION_CHANNEL = "desktop:google-notification";

export const GOOGLE_SITES: Record<
  GoogleBrowserApp,
  { readonly host: string; readonly url: string; readonly settingsUrl: string }
> = {
  gmail: {
    host: "mail.google.com",
    url: "https://mail.google.com/mail/u/0/",
    settingsUrl: "https://mail.google.com/mail/u/0/#settings/general",
  },
  chat: {
    host: "chat.google.com",
    url: "https://chat.google.com/",
    settingsUrl: "https://chat.google.com/",
  },
  calendar: {
    host: "calendar.google.com",
    url: "https://calendar.google.com/calendar/u/0/r",
    settingsUrl: "https://calendar.google.com/calendar/u/0/r/settings",
  },
};

export const signInUrl = (app: GoogleBrowserApp) =>
  `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(GOOGLE_SITES[app].url)}`;

/** Gmail's own new-message page, with the recipient and subject filled in by Google. */
export const composeUrl = (address: string, subject: string) =>
  `https://mail.google.com/mail/u/0/?fs=1&tf=cm&to=${encodeURIComponent(address)}&su=${encodeURIComponent(subject)}`;

const parse = (rawUrl: string) => {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
};

/** Pages these windows may go to. Sign-in passes through YouTube and country domains. */
export function isGoogleUrl(rawUrl: string) {
  const url = parse(rawUrl);
  if (url === null || url.protocol !== "https:") return false;
  const { hostname } = url;
  return (
    hostname === "google.com" ||
    hostname.endsWith(".google.com") ||
    hostname === "accounts.youtube.com" ||
    /^accounts\.google\.(?:[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(hostname)
  );
}

/** The site a page or notification belongs to, or null for any other origin. */
export function googleAppOf(rawUrl: string): GoogleBrowserApp | null {
  const url = parse(rawUrl);
  if (url === null || url.protocol !== "https:") return null;
  const found = (Object.keys(GOOGLE_SITES) as ReadonlyArray<GoogleBrowserApp>).find(
    (app) => GOOGLE_SITES[app].host === url.hostname,
  );
  return found ?? null;
}

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;

/** "Inbox (3) - a@b.com - Gmail", or "Google Account: Name (a@b.com)". */
export const accountIn = (text: string) => ADDRESS.exec(text)?.[0] ?? null;

/** The inbox's unread count from Gmail's title; null for a title that is not the inbox's. */
export function gmailUnread(title: string) {
  const match = /^Inbox(?: \(([\d,]+)\))? - \S+@\S+ - /.exec(title);
  return match === null ? null : Number((match[1] ?? "0").replaceAll(",", ""));
}

const REPEAT_MS = 10_000;

/** One site can raise the same notification from its page and its service worker. */
export function makeRepeatFilter() {
  const seen = new Map<string, number>();
  return (key: string, now: number) => {
    for (const [known, at] of seen) if (now - at > REPEAT_MS) seen.delete(known);
    const repeat = seen.has(key);
    seen.set(key, now);
    return repeat;
  };
}
