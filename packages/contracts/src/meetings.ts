import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Where a meeting's words come from: Wispr Flow recordings, or notes that arrive by email. */
export const MeetingSource = Schema.Literals(["wispr-flow", "email"]);
export type MeetingSource = typeof MeetingSource.Type;

export const MeetingId = TrimmedNonEmptyString.pipe(Schema.brand("MeetingId"));
export type MeetingId = typeof MeetingId.Type;

export const MeetingTaskId = TrimmedNonEmptyString.pipe(Schema.brand("MeetingTaskId"));
export type MeetingTaskId = typeof MeetingTaskId.Type;

/** `skipped` is an email that looked like meeting notes and wasn't. */
export const MeetingStatus = Schema.Literals(["waiting", "reading", "read", "failed", "skipped"]);
export type MeetingStatus = typeof MeetingStatus.Type;

export const MeetingLink = Schema.Struct({
  kind: Schema.Literals(["call", "calendar", "note", "email", "file"]),
  url: Schema.String,
});
export type MeetingLink = typeof MeetingLink.Type;

/** One subject of a meeting. A task names it by `title`. */
export const MeetingNote = Schema.Struct({
  title: Schema.String,
  summary: Schema.String,
  points: Schema.Array(Schema.String),
  /** When it was said, as the source wrote it, such as "14:04". */
  saidAt: Schema.NullOr(Schema.String),
});
export type MeetingNote = typeof MeetingNote.Type;

export const Meeting = Schema.Struct({
  id: MeetingId,
  source: MeetingSource,
  /** The id the source knows it by. */
  externalId: TrimmedNonEmptyString,
  title: Schema.String,
  startedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
  people: Schema.Array(Schema.String),
  links: Schema.Array(MeetingLink),
  status: MeetingStatus,
  summary: Schema.String,
  decisions: Schema.Array(Schema.String),
  notes: Schema.Array(MeetingNote),
  error: Schema.NullOr(Schema.String),
  readAt: Schema.NullOr(IsoDateTime),
});
export type Meeting = typeof Meeting.Type;

/** `listed` tasks are on the development list and wait to be started. */
export const MeetingTaskStatus = Schema.Literals([
  "proposed",
  "listed",
  "started",
  "done",
  "dismissed",
]);
export type MeetingTaskStatus = typeof MeetingTaskStatus.Type;

export const MeetingTaskRelated = Schema.Union([
  Schema.Struct({ type: Schema.Literal("thread"), threadId: ThreadId, title: Schema.String }),
  Schema.Struct({ type: Schema.Literal("task"), taskId: MeetingTaskId, title: Schema.String }),
]);
export type MeetingTaskRelated = typeof MeetingTaskRelated.Type;

export const MeetingTask = Schema.Struct({
  id: MeetingTaskId,
  meetingId: MeetingId,
  status: MeetingTaskStatus,
  /** Someone else's work, kept as a follow-up. */
  owner: Schema.NullOr(Schema.String),
  title: TrimmedNonEmptyString,
  what: Schema.String,
  why: Schema.String,
  askedBy: Schema.NullOr(Schema.String),
  /** The words it comes from, as they were said or written. */
  quote: Schema.NullOr(Schema.String),
  due: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  unclear: Schema.Array(Schema.String),
  /** What the user said to the open questions. */
  answers: Schema.Array(Schema.Struct({ question: Schema.String, answer: Schema.String })),
  /** The title of the meeting note it came out of. */
  topic: Schema.NullOr(Schema.String),
  saidAt: Schema.NullOr(Schema.String),
  /** Software work, which is asked where it should go. */
  development: Schema.Boolean,
  /** The skill Eir would send it to; null suggests the development list. */
  suggestedSkill: Schema.NullOr(Schema.String),
  /** The skill it was sent to, and the thread that does the sending. */
  sentTo: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  /** How Eir suggests going about it. */
  advice: Schema.String,
  related: Schema.Array(MeetingTaskRelated),
  createdAt: IsoDateTime,
});
export type MeetingTask = typeof MeetingTask.Type;

export const MeetingSourceState = Schema.Struct({
  source: MeetingSource,
  connected: Schema.Boolean,
  /** Signed in through `gws`, which Settings, Google manages. */
  via: Schema.optionalKey(Schema.Literal("gws")),
  /** Its sign-in server registers no apps itself, and no client is saved yet. */
  needsClient: Schema.Boolean,
  checking: Schema.Boolean,
  checkedAt: Schema.NullOr(IsoDateTime),
  /** Why the last check failed; null after one that worked. */
  error: Schema.NullOr(Schema.String),
});
export type MeetingSourceState = typeof MeetingSourceState.Type;

/** A calendar meeting that has not ended yet. */
export const UpcomingMeeting = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.String,
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  joinUrl: Schema.NullOr(Schema.String),
  people: Schema.Array(Schema.String),
  /** From the last read meeting with the same people. `owner` is null for the user's own. */
  openTasks: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      owner: Schema.NullOr(Schema.String),
      done: Schema.Boolean,
    }),
  ),
});
export type UpcomingMeeting = typeof UpcomingMeeting.Type;

/** A place to send a task that a skill on this machine added. */
export const MeetingDestination = Schema.Struct({
  /** The skill's folder name, which is how an agent asks for it. */
  skill: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  suggestWhen: Schema.String,
  confirmTitle: TrimmedNonEmptyString,
  confirmButton: TrimmedNonEmptyString,
});
export type MeetingDestination = typeof MeetingDestination.Type;

export const MeetingTurn = Schema.Struct({
  speaker: Schema.NullOr(Schema.String),
  saidAt: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type MeetingTurn = typeof MeetingTurn.Type;

/** Asked from the source each time; never stored. */
export const MeetingTranscript = Schema.Struct({ turns: Schema.Array(MeetingTurn) });
export type MeetingTranscript = typeof MeetingTranscript.Type;

export const MeetingsSnapshot = Schema.Struct({
  sources: Schema.Array(MeetingSourceState),
  /** Newest first, without skipped ones. */
  meetings: Schema.Array(Meeting),
  tasks: Schema.Array(MeetingTask),
  destinations: Schema.Array(MeetingDestination),
  /** Soonest first. */
  upcoming: Schema.Array(UpcomingMeeting),
});
export type MeetingsSnapshot = typeof MeetingsSnapshot.Type;

export const MeetingsSourceInput = Schema.Struct({ source: MeetingSource });
export type MeetingsSourceInput = typeof MeetingsSourceInput.Type;

export const MeetingsConnectInput = Schema.Struct({
  source: MeetingSource,
  client: Schema.optionalKey(
    Schema.Struct({ clientId: TrimmedNonEmptyString, clientSecret: TrimmedNonEmptyString }),
  ),
});
export type MeetingsConnectInput = typeof MeetingsConnectInput.Type;

export const MeetingsConnectResult = Schema.Struct({
  /** The page to approve on; null when nothing is left to approve. */
  authorizationUrl: Schema.NullOr(Schema.String),
});
export type MeetingsConnectResult = typeof MeetingsConnectResult.Type;

export const MeetingsConnectCompleteInput = Schema.Struct({
  source: MeetingSource,
  callbackUrl: TrimmedNonEmptyString,
});
export type MeetingsConnectCompleteInput = typeof MeetingsConnectCompleteInput.Type;

export const MeetingsReadInput = Schema.Struct({ meetingId: MeetingId });
export type MeetingsReadInput = typeof MeetingsReadInput.Type;

export const MeetingsSetTaskStatusInput = Schema.Struct({
  taskIds: Schema.Array(MeetingTaskId),
  status: MeetingTaskStatus,
  /** Only for tasks just sent to a skill. */
  sent: Schema.optionalKey(Schema.Struct({ skill: TrimmedNonEmptyString, threadId: ThreadId })),
});
export type MeetingsSetTaskStatusInput = typeof MeetingsSetTaskStatusInput.Type;

export const MeetingsEditTaskInput = Schema.Struct({
  taskId: MeetingTaskId,
  title: TrimmedNonEmptyString,
  what: Schema.String,
  due: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  /** Answers one open question; an empty answer takes it back. */
  answer: Schema.optionalKey(Schema.Struct({ question: Schema.String, answer: Schema.String })),
});
export type MeetingsEditTaskInput = typeof MeetingsEditTaskInput.Type;

export class MeetingsError extends Schema.TaggedError<MeetingsError>()("MeetingsError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}
