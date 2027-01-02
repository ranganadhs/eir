import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GoogleBrowserApp } from "./desktopGoogle.ts";

export const MailId = TrimmedNonEmptyString.pipe(Schema.brand("MailId"));
export type MailId = typeof MailId.Type;

export const ReminderId = TrimmedNonEmptyString.pipe(Schema.brand("ReminderId"));
export type ReminderId = typeof ReminderId.Type;

/** `reply`: someone waits for an answer. `read`: worth knowing. `nothing`: nothing to do. */
export const MailBucket = Schema.Literals(["reply", "read", "nothing"]);
export type MailBucket = typeof MailBucket.Type;

export const MailTurn = Schema.Struct({
  from: Schema.String,
  /** Written by the signed-in user. */
  mine: Schema.Boolean,
  at: IsoDateTime,
  text: Schema.String,
  /** The email as Gmail showed it. For the user's screen only; no model reads it. */
  html: Schema.optionalKey(Schema.String),
});
export type MailTurn = typeof MailTurn.Type;

/** One email thread or chat conversation, with what the model made of it. */
export const MailMessage = Schema.Struct({
  /** Absent for email. */
  channel: Schema.optionalKey(Schema.Literal("chat")),
  /** Came as a notification from a Google window in the desktop app, so only its preview is here. */
  browser: Schema.optionalKey(GoogleBrowserApp),
  /** Set once the whole Gmail thread was read in its window: where a reply would go. */
  replyTo: Schema.optionalKey(
    Schema.Struct({
      threadId: Schema.String,
      messageId: Schema.String,
      subject: Schema.String,
      address: Schema.String,
      name: Schema.String,
      others: Schema.Array(Schema.String),
    }),
  ),
  /** A new mail the user asked the Chief for; `reply` holds its text and `replyTo` its address. */
  outgoing: Schema.optionalKey(Schema.Boolean),
  /** When the person a new mail went to wrote back. */
  answeredAt: Schema.optionalKey(IsoDateTime),
  /** Why there is no draft, or why a reply may or may not have gone out. */
  note: Schema.optionalKey(Schema.String),
  /** The thread's id at the source. */
  id: MailId,
  /** The last email in it, which a reply answers. */
  lastMessageId: TrimmedNonEmptyString,
  from: Schema.String,
  subject: Schema.String,
  receivedAt: IsoDateTime,
  url: Schema.NullOr(Schema.String),
  status: Schema.Literals(["waiting", "read", "failed"]),
  error: Schema.NullOr(Schema.String),
  bucket: MailBucket,
  /** One sentence for the list. */
  line: Schema.String,
  summary: Schema.String,
  facts: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
  /** Work Eir could do about it; empty when there is none. */
  task: Schema.String,
  taskWhy: Schema.String,
  /** A day worth a reminder, as YYYY-MM-DD; empty when there is none. */
  remindOn: Schema.String,
  /** The suggested reply, never sent without the user's yes; empty when there is none. */
  reply: Schema.String,
  state: Schema.Literals(["open", "ignored", "sent"]),
  turns: Schema.Array(MailTurn),
  /** The Chief should hear about it: it needs the user, or nobody could tell. */
  needsUser: Schema.optionalKey(Schema.Boolean),
});
export type MailMessage = typeof MailMessage.Type;

/** Chat read through `gws` carries `channel`; a Chat window's notification only `browser`. */
export const isChatMessage = (mail: Pick<MailMessage, "channel" | "browser">) =>
  mail.channel === "chat" || mail.browser === "chat";

export const ReminderTarget = Schema.Union([
  Schema.Struct({ type: Schema.Literal("meeting-task"), id: TrimmedNonEmptyString }),
  Schema.Struct({ type: Schema.Literal("mail"), id: TrimmedNonEmptyString }),
]);
export type ReminderTarget = typeof ReminderTarget.Type;

export const Reminder = Schema.Struct({
  id: ReminderId,
  target: ReminderTarget,
  title: TrimmedNonEmptyString,
  at: IsoDateTime,
  /** Set once a window has told the user. */
  shownAt: Schema.NullOr(IsoDateTime),
});
export type Reminder = typeof Reminder.Type;

export const MessagesSnapshot = Schema.Struct({
  /** Gmail is signed in. It is the same sign-in the meetings use. */
  connected: Schema.Boolean,
  checking: Schema.Boolean,
  checkedAt: Schema.NullOr(IsoDateTime),
  error: Schema.NullOr(Schema.String),
  /** Newest first. */
  messages: Schema.Array(MailMessage),
  /** Soonest first. */
  reminders: Schema.Array(Reminder),
  readToday: NonNegativeInt,
});
export type MessagesSnapshot = typeof MessagesSnapshot.Type;

export const MessagesIdInput = Schema.Struct({ id: MailId });
export type MessagesIdInput = typeof MessagesIdInput.Type;

export const MessagesDraftInput = Schema.Struct({
  id: MailId,
  /** How to change the reply, such as "shorter"; empty writes another one. */
  instruction: Schema.String.check(Schema.isMaxLength(2_000)),
});
export type MessagesDraftInput = typeof MessagesDraftInput.Type;

export const MessagesSendInput = Schema.Struct({
  id: MailId,
  /** The exact text the user said yes to. */
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(50_000)),
});
export type MessagesSendInput = typeof MessagesSendInput.Type;

export const MessagesSetStateInput = Schema.Struct({
  id: MailId,
  /** `sent` only records what the desktop app reported for a browser message; it sends nothing. */
  state: Schema.Literals(["open", "ignored", "sent"]),
  /** With `sent`, the text that went out. */
  reply: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(50_000))),
  /** Shown on the message; set when nobody can tell whether the reply went out. */
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type MessagesSetStateInput = typeof MessagesSetStateInput.Type;

export const MessagesRemindInput = Schema.Struct({
  target: ReminderTarget,
  title: TrimmedNonEmptyString,
  at: IsoDateTime,
});
export type MessagesRemindInput = typeof MessagesRemindInput.Type;

export const MessagesReminderInput = Schema.Struct({ reminderId: ReminderId });
export type MessagesReminderInput = typeof MessagesReminderInput.Type;

export class MessagesError extends Schema.TaggedError<MessagesError>()("MessagesError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}
