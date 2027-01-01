import type { JobStallAction, JobTask, JobTaskCheck } from "@t3tools/contracts/jobs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { StallFinding } from "./stallCheck.ts";

export interface StallQuestion {
  readonly task: JobTask;
  readonly details: string;
  readonly finding: StallFinding;
  /** Earlier checks since the task last started. */
  readonly checks: ReadonlyArray<JobTaskCheck>;
  /** What Eir does when nobody decides. */
  readonly suggested: JobStallAction;
}

export interface StallDecision {
  readonly action: JobStallAction;
  /** What the agent is told, instead of Eir's own words. */
  readonly message?: string;
}

/**
 * Where the lead agent can investigate a silent task itself. Null, a defect or no answer within
 * five minutes leaves it to Eir's own rules, so a silent lead never leaves a task silent.
 */
export const StallAdvisor = Context.Reference<
  (question: StallQuestion) => Effect.Effect<StallDecision | null>
>("t3/jobs/StallAdvisor", { defaultValue: () => () => Effect.succeed(null) });
