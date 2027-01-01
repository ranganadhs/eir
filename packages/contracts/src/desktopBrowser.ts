import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GoogleBrowserApp, GoogleThreadResult } from "./desktopGoogle.ts";

const TabKey = {
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
};

export const DesktopBrowserEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("attached"), ...TabKey }),
  /** Its `<webview>` went away: closed, crashed, swapped, or devtools took the debugger. */
  Schema.Struct({ type: Schema.Literal("detached"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  /**
   * The tab's page failed to load. The desktop starts a tab's first load before
   * the server connects, so the server cannot always observe the failure itself.
   */
  Schema.Struct({
    type: Schema.Literal("loadFailed"),
    ...TabKey,
    url: Schema.String,
    code: Schema.Int,
    description: Schema.String,
  }),
  /** Its `<webview>` started or stopped being on screen in a desktop window. */
  Schema.Struct({ type: Schema.Literal("shown"), ...TabKey, shown: Schema.Boolean }),
  /** The desktop app's own recorder, which can film a tab that is not on screen, started or stopped. */
  Schema.Struct({ type: Schema.Literal("recording"), ...TabKey, recording: Schema.Boolean }),
  /** A notification from one of the hidden Google windows: text strangers wrote. Never log it. */
  Schema.Struct({
    type: Schema.Literal("googleNotification"),
    app: GoogleBrowserApp,
    title: Schema.String.check(Schema.isMaxLength(500)),
    body: Schema.String.check(Schema.isMaxLength(4_000)),
    /** Found in the inbox rather than announced, so one already kept is left alone. */
    caughtUp: Schema.optionalKey(Schema.Boolean),
  }),
  /** The answer to `googleRead`. */
  Schema.Struct({
    type: Schema.Literal("googleThread"),
    requestId: Schema.String,
    result: GoogleThreadResult,
  }),
]);
export type DesktopBrowserEvent = typeof DesktopBrowserEvent.Type;

export const DesktopBrowserCommand = Schema.Union([
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  Schema.Struct({ type: Schema.Literal("release"), ...TabKey }),
  Schema.Struct({
    type: Schema.Literal("pointer"),
    ...TabKey,
    phase: Schema.Literals(["move", "click"]),
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  /** The size a streamed viewer asks for; the page takes it only while no desktop window shows it. */
  Schema.Struct({
    type: Schema.Literal("viewerSize"),
    ...TabKey,
    size: Schema.NullOr(Schema.Struct({ width: Schema.Int, height: Schema.Int })),
  }),
  /** Whether an agent turn runs on the thread, so the tabs it uses stay focused between steps. */
  Schema.Struct({
    type: Schema.Literal("turn"),
    threadId: TrimmedNonEmptyString,
    active: Schema.Boolean,
  }),
  /** Read the thread a Gmail notification was about. There is no command that sends. */
  Schema.Struct({
    type: Schema.Literal("googleRead"),
    requestId: Schema.String,
    /** The notification's title and text, which pick the thread out of the inbox. */
    from: Schema.String,
    preview: Schema.String,
  }),
  /** Tell the user something about their mail, such as a draft that waits for their yes. */
  Schema.Struct({ type: Schema.Literal("googleAlert"), title: Schema.String, body: Schema.String }),
]);
export type DesktopBrowserCommand = typeof DesktopBrowserCommand.Type;
