import { scrubFeedbackText } from "@t3tools/shared/telemetryScrub";
import * as Schema from "effect/Schema";

const MESSAGE_MAX_CHARS = 2_000;
/** A block longer than this was pasted, not typed. */
const PASTED_BLOCK_LINES = 12;
const PASTED_BLOCK_CHARS = 1_500;

/** The fields of a stored message that say who wrote it. */
export const StoredMessage = Schema.Struct({
  createdBy: Schema.String,
  creationSource: Schema.String,
  text: Schema.String,
  scheduledTaskId: Schema.optional(Schema.Unknown),
  senderThreadId: Schema.optional(Schema.Unknown),
  linkedSender: Schema.optional(Schema.Unknown),
  delegatedCompletion: Schema.optional(Schema.Unknown),
  notification: Schema.optional(Schema.Unknown),
  idleCompaction: Schema.optional(Schema.Unknown),
  workflowScript: Schema.optional(Schema.Boolean),
  context: Schema.optional(
    Schema.Struct({
      guest: Schema.optional(Schema.Unknown),
      records: Schema.optional(
        Schema.Array(
          Schema.Struct({ kind: Schema.String, pullRequest: Schema.optional(Schema.Unknown) }),
        ),
      ),
    }),
  ),
});
export type StoredMessage = typeof StoredMessage.Type;

/**
 * True only for a message the user wrote in one of their own clients. Everything else (agents,
 * schedules, webhooks, guests, linked machines, imports) must never teach anything.
 */
export function isTypedByUser(message: StoredMessage): boolean {
  return (
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    message.idleCompaction === undefined &&
    message.workflowScript !== true &&
    message.context?.guest === undefined &&
    // A pull request helper's prompt is the app's words, not the user's.
    !message.context?.records?.some((record) => record.pullRequest !== undefined)
  );
}

const PRIVATE_KEY =
  /-----BEGIN[A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END[A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const NAMED_SECRET =
  /\b(password|passwd|pwd|passcode|pin|otp|secret|token|api[ _-]?key|access[ _-]?key|client[ _-]?secret)(["']?\s*(?:is\b|:|=)\s*)("[^"\n]*"|'[^'\n]*'|\S+)/gi;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** Removes anything shaped like a secret before the text is stored or sent to a model. */
export function removeSecrets(text: string): string {
  const named = text
    .replace(PRIVATE_KEY, "[redacted]")
    .replace(NAMED_SECRET, "$1$2[redacted]")
    .replace(BEARER, "$1 [redacted]");
  return scrubFeedbackText(named, [], MESSAGE_MAX_CHARS).text;
}

const EMAIL_HEADER = /^\s*(from|to|cc|sent|date|subject):\s/i;

/** Drops what reads as pasted in: code, quotes, tagged blocks, emails and long blocks. */
export function removePasted(text: string): string {
  const lines = text
    .replace(/```[\s\S]*?(?:```|$)/g, "")
    .replace(/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    // Attached context chips stand for text the user did not type.
    .replace(/!?\[[^\]\n]*\]\(t3-context:[^)\s]*\)/g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"));
  const headers = lines.flatMap((line, index) => (EMAIL_HEADER.test(line) ? [index] : []));
  const typed = headers.length >= 2 ? lines.slice(0, headers[0]) : lines;
  return typed
    .join("\n")
    .split(/\n\s*\n/)
    .filter(
      (block) =>
        block.length <= PASTED_BLOCK_CHARS && block.split("\n").length <= PASTED_BLOCK_LINES,
    )
    .join("\n\n")
    .trim();
}

/** The user's own words in a message, ready for a model, or "" when there are none. */
export function learnableText(message: StoredMessage): string {
  if (!isTypedByUser(message) || message.text.trimStart().startsWith("/")) return "";
  // Keys first: a key block is long enough to be dropped as pasted before it is recognised.
  return removeSecrets(removePasted(message.text.replace(PRIVATE_KEY, "[redacted]"))).trim();
}
