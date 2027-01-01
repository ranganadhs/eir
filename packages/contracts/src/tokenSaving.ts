import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { UsageDay } from "./usage.ts";

export const TokenSavingSummaryInput = Schema.Struct({
  sinceDay: UsageDay,
  untilDay: UsageDay,
  /** IANA zone the days are counted in. */
  timeZone: TrimmedNonEmptyString,
});
export type TokenSavingSummaryInput = typeof TokenSavingSummaryInput.Type;

/** Counted from the text at about four characters a token, so an estimate and not a bill. */
export const TokenSavingTotals = Schema.Struct({
  estimatedTokensBefore: NonNegativeInt,
  estimatedTokensAfter: NonNegativeInt,
  /** Tool outputs that were shortened. */
  outputs: NonNegativeInt,
});
export type TokenSavingTotals = typeof TokenSavingTotals.Type;

export const TokenSavingSummary = Schema.Struct({
  total: TokenSavingTotals,
  /** Days with at least one shortened output, oldest first. */
  days: Schema.Array(Schema.Struct({ day: UsageDay, ...TokenSavingTotals.fields })),
  /** Threads that saved the most, largest first. */
  threads: Schema.Array(Schema.Struct({ threadId: ThreadId, ...TokenSavingTotals.fields })),
});
export type TokenSavingSummary = typeof TokenSavingSummary.Type;

export class TokenSavingError extends Schema.TaggedError<TokenSavingError>()("TokenSavingError", {
  reason: Schema.Literals(["invalid-window", "read-failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "invalid-window"
      ? "That period or time zone is not valid."
      : "Couldn't read how much was saved.";
  }
}
