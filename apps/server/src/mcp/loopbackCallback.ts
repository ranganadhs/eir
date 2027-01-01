// oxlint-disable effecttsgo/node-builtin-import -- a one-request listener that lives only as long as the sign-in.
import * as NodeHttp from "node:http";

import * as Effect from "effect/Effect";

const PAGE = `<!doctype html><meta charset="utf-8"><title>Eir</title>
<body style="font:16px system-ui;display:grid;place-items:center;height:90vh">
<p>You can close this tab and go back to Eir.</p>`;

/**
 * The address a browser on this computer is sent to after it approves `authorizationUrl`. Sign-ins
 * from another device never arrive here, so the user can still paste the address instead.
 */
export const awaitLoopbackCallback = (authorizationUrl: string) =>
  Effect.callback<string>((resume) => {
    const asked = new URL(authorizationUrl).searchParams;
    const redirect = URL.parse(asked.get("redirect_uri") ?? "");
    if (redirect?.hostname !== "127.0.0.1") return;
    const server = NodeHttp.createServer((request, response) => {
      const url = URL.parse(request.url ?? "/", redirect.origin);
      if (request.method !== "GET" || url?.pathname !== redirect.pathname) {
        response.writeHead(404).end();
        return;
      }
      // A stray request must not end the wait for the real one.
      if (url.searchParams.get("state") !== asked.get("state")) {
        response.writeHead(400).end("This doesn't belong to the sign-in in progress.");
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
      resume(Effect.succeed(url.toString()));
    });
    // A taken port only costs the shortcut; pasting still works.
    server.on("error", () => server.close());
    server.listen(Number(redirect.port), "127.0.0.1");
    return Effect.sync(() => {
      server.close();
      server.closeIdleConnections();
    });
  });
