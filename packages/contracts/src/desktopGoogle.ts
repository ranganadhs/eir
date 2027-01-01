import * as Schema from "effect/Schema";

/** The Google sites the desktop app keeps open in hidden windows. */
export const GoogleBrowserApp = Schema.Literals(["gmail", "chat", "calendar"]);
export type GoogleBrowserApp = typeof GoogleBrowserApp.Type;

export const DesktopGoogleState = Schema.Struct({
  signedIn: Schema.Boolean,
  /** Read from the page title or account button; null until a page shows it. */
  account: Schema.NullOr(Schema.String),
  apps: Schema.Array(GoogleBrowserApp),
  sites: Schema.Array(
    Schema.Struct({
      app: GoogleBrowserApp,
      page: Schema.Literals(["loading", "signed-out", "ready"]),
      /** Proof that the site's notifications work; null until one arrives. */
      notifiedAt: Schema.NullOr(Schema.String),
    }),
  ),
});
export type DesktopGoogleState = typeof DesktopGoogleState.Type;

/** One Gmail thread as the signed-in window shows it. Strangers wrote its text: never log it. */
export const GoogleThread = Schema.Struct({
  threadId: Schema.String,
  /** The newest message, which a reply answers. */
  messageId: Schema.String,
  subject: Schema.String,
  /** Who a reply goes to: the sender of the newest message that is not the user's. */
  address: Schema.String,
  name: Schema.String,
  /** Everyone else on that message; a reply leaves them out. */
  others: Schema.Array(Schema.String),
  messages: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      mine: Schema.Boolean,
      text: Schema.String,
      html: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type GoogleThread = typeof GoogleThread.Type;

export const GoogleThreadResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), thread: GoogleThread }),
  Schema.Struct({ ok: Schema.Literal(false), problem: Schema.String }),
]);
export type GoogleThreadResult = typeof GoogleThreadResult.Type;

/** What the card showed. The desktop sends this text to this address only. */
export const GoogleOutgoing = Schema.Struct({
  /** The message's id in Eir, which a new mail is only ever sent once under. */
  id: Schema.String,
  /** The thread a reply goes into; absent for a new mail. */
  thread: Schema.optionalKey(Schema.Struct({ threadId: Schema.String, messageId: Schema.String })),
  address: Schema.String,
  subject: Schema.String,
  text: Schema.String,
});
export type GoogleOutgoing = typeof GoogleOutgoing.Type;

/** `unknown`: Send was pressed and Gmail did not confirm, so it must not be tried again. */
export const GoogleSendResult = Schema.Struct({
  outcome: Schema.Literals(["sent", "not-sent", "unknown"]),
  problem: Schema.optionalKey(Schema.String),
});
export type GoogleSendResult = typeof GoogleSendResult.Type;
