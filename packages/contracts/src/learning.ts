import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const LearningKind = Schema.Literals(["behaviour", "skill", "rule"]);
export type LearningKind = typeof LearningKind.Type;

export const LearningQuote = Schema.Struct({
  text: Schema.String,
  threadTitle: Schema.String,
  saidAt: Schema.String,
});
export type LearningQuote = typeof LearningQuote.Type;

/** Something suggested from the user's own words, waiting for a yes or a no. */
export const LearningProposal = Schema.Struct({
  id: Schema.String,
  kind: LearningKind,
  title: Schema.String,
  body: Schema.String,
  reason: Schema.String,
  /** The project folder a rule belongs to; null for behaviours and skills. */
  project: Schema.NullOr(Schema.String),
  projectTitle: Schema.NullOr(Schema.String),
  quotes: Schema.Array(LearningQuote),
  /** A kept item that says the opposite. */
  conflictsWith: Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String })),
  createdAt: Schema.String,
});
export type LearningProposal = typeof LearningProposal.Type;

/** A kept Markdown file. `id` is its path inside the learning folder. */
export const LearnedItem = Schema.Struct({
  id: Schema.String,
  kind: LearningKind,
  title: Schema.String,
  body: Schema.String,
  project: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  learnedAt: Schema.NullOr(Schema.String),
  /** Agent sessions it was given to. */
  usedCount: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type LearnedItem = typeof LearnedItem.Type;

export const LearningSettings = Schema.Struct({
  enabled: Schema.Boolean,
  /** Local time of the daily check, "HH:mm". */
  reviewTime: Schema.String,
  skipProjects: Schema.Array(ProjectId),
  /** Ask about rules unused this long; null never asks. */
  unusedAfterDays: Schema.NullOr(Schema.Number),
});
export type LearningSettings = typeof LearningSettings.Type;

export const LearningSnapshot = Schema.Struct({
  settings: LearningSettings,
  proposals: Schema.Array(LearningProposal),
  items: Schema.Array(LearnedItem),
  rejected: Schema.Array(
    Schema.Struct({ id: Schema.String, kind: LearningKind, title: Schema.String }),
  ),
  /** Ids of items to ask about, when the user set a period. */
  unused: Schema.Array(Schema.String),
  /** What the last check read. */
  lastReview: Schema.NullOr(
    Schema.Struct({
      at: Schema.String,
      messages: Schema.Number,
      conversations: Schema.Number,
    }),
  ),
  error: Schema.NullOr(Schema.String),
  /** Where the Markdown files are. */
  directory: Schema.String,
});
export type LearningSnapshot = typeof LearningSnapshot.Type;

export const LearningDecideInput = Schema.Struct({
  proposalId: Schema.String,
  decision: Schema.Literals(["keep", "no"]),
  /** Set when the user edited the suggestion before keeping it. */
  title: Schema.optional(TrimmedNonEmptyString),
  body: Schema.optional(Schema.String),
});
export type LearningDecideInput = typeof LearningDecideInput.Type;

export const LearningSaveItemInput = Schema.Struct({
  id: Schema.String,
  title: TrimmedNonEmptyString,
  body: Schema.String,
  enabled: Schema.Boolean,
});
export type LearningSaveItemInput = typeof LearningSaveItemInput.Type;

export const LearningItemInput = Schema.Struct({ id: Schema.String });
export type LearningItemInput = typeof LearningItemInput.Type;

export const LearningConfigureInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  reviewTime: Schema.optional(Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/))),
  skipProjects: Schema.optional(Schema.Array(ProjectId)),
  unusedAfterDays: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type LearningConfigureInput = typeof LearningConfigureInput.Type;

export class LearningError extends Schema.TaggedError<LearningError>()("LearningError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
