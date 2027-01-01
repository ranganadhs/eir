import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { MeetingTaskId } from "./meetings.ts";
import { ModelSelection } from "./modelSelection.ts";
import { TaskRepositoryInput, TaskWorkspaceId } from "./taskWorkspaces.ts";

export const JobId = TrimmedNonEmptyString.pipe(Schema.brand("JobId"));
export type JobId = typeof JobId.Type;

export const JobTaskId = TrimmedNonEmptyString.pipe(Schema.brand("JobTaskId"));
export type JobTaskId = typeof JobTaskId.Type;

export const JobTaskState = Schema.Literals([
  "planned",
  "waiting_for_approval",
  "queued",
  "allocated",
  "running",
  "checking",
  "done",
  "waiting_for_user",
  "paused",
  "retrying",
  "failed",
  "cancelled",
]);
export type JobTaskState = typeof JobTaskState.Type;

/** Every move a task can make. `retrying` waits in line like `queued`, for another attempt. */
export const JOB_TASK_MOVES: Readonly<Record<JobTaskState, ReadonlyArray<JobTaskState>>> = {
  planned: ["waiting_for_approval", "queued", "cancelled"],
  waiting_for_approval: ["queued", "cancelled"],
  queued: ["allocated", "paused", "cancelled"],
  // Back to `queued` only when Eir stopped before the agent existed.
  allocated: ["running", "queued", "paused", "failed", "cancelled"],
  running: ["checking", "waiting_for_user", "paused", "failed", "cancelled"],
  checking: ["done", "retrying", "cancelled"],
  done: [],
  waiting_for_user: ["running", "checking", "paused", "failed", "cancelled"],
  paused: ["queued", "cancelled"],
  retrying: ["allocated", "paused", "cancelled"],
  failed: ["retrying", "cancelled"],
  cancelled: ["retrying"],
};

export const canMoveJobTask = (from: JobTaskState, to: JobTaskState) =>
  JOB_TASK_MOVES[from].includes(to);

export const JobTaskPriority = Schema.Literals(["high", "normal", "low"]);
export type JobTaskPriority = typeof JobTaskPriority.Type;

/** What a task mostly does. Eir learns how much memory each kind needs in each project. */
export const JobTaskKind = Schema.Literals(["lookup", "edit", "review", "test", "build", "other"]);
export type JobTaskKind = typeof JobTaskKind.Type;

export const JobTaskSource = Schema.Union([
  Schema.Struct({ type: Schema.Literal("user") }),
  Schema.Struct({ type: Schema.Literal("lead") }),
  Schema.Struct({ type: Schema.Literal("meeting"), meetingTaskId: MeetingTaskId }),
  Schema.Struct({ type: Schema.Literal("email") }),
]);
export type JobTaskSource = typeof JobTaskSource.Type;

/** `eir` is the queue itself. */
export const JobActor = Schema.Literals(["user", "agent", "eir"]);
export type JobActor = typeof JobActor.Type;

/** Why a waiting task has not started. */
export const JobTaskWait = Schema.Union([
  Schema.Struct({ type: Schema.Literal("dependencies"), taskIds: Schema.Array(JobTaskId) }),
  Schema.Struct({ type: Schema.Literal("memory"), reason: Schema.NullOr(Schema.String) }),
  /** Another task goes first. */
  Schema.Struct({ type: Schema.Literal("turn") }),
  /** Everything was stopped. */
  Schema.Struct({ type: Schema.Literal("held") }),
]);
export type JobTaskWait = typeof JobTaskWait.Type;

export const JobStallCause = Schema.Literals([
  "hung_command",
  /** It waits on purpose: for CI, a dev server, a timer or work it left in the background. */
  "waiting_command",
  /** Nobody can tell whether the step hangs. */
  "unclear_command",
  /** It was started but never gave a first sign. */
  "no_start",
  "question",
  "usage_limit",
  "lost_connection",
  "dead_process",
  "repeating_loop",
  "slow_step",
]);
export type JobStallCause = typeof JobStallCause.Type;

export const JobStallAction = Schema.Literals([
  "look_again",
  "pass_question",
  "stop_command",
  "nudge",
  /** Continues in the same thread, with the work so far. */
  "restart",
  /** Continues in the same thread with another agent. */
  "hand_over",
  "ask_user",
]);
export type JobStallAction = typeof JobStallAction.Type;

/** One look at a task that showed nothing new for a while. */
export const JobTaskCheck = Schema.Struct({
  at: IsoDateTime,
  /** How long nothing new had come. */
  silentMinutes: NonNegativeInt,
  cause: JobStallCause,
  /** The command or step it is about. */
  subject: Schema.NullOr(Schema.String),
  finding: Schema.String,
  action: JobStallAction,
  decidedBy: Schema.Literals(["eir", "lead"]),
  /** Null until something new came after it, or another check found nothing had. */
  helped: Schema.NullOr(Schema.Boolean),
});
export type JobTaskCheck = typeof JobTaskCheck.Type;

export const Job = Schema.Struct({
  id: JobId,
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  createdAt: IsoDateTime,
  /** Set while every task is done or cancelled. A failed task keeps its job open. */
  settledAt: Schema.NullOr(IsoDateTime),
});
export type Job = typeof Job.Type;

export const JobTask = Schema.Struct({
  id: JobTaskId,
  jobId: JobId,
  title: TrimmedNonEmptyString,
  state: JobTaskState,
  /** Why it is in this state. */
  reason: Schema.String,
  stateSince: IsoDateTime,
  source: JobTaskSource,
  kind: JobTaskKind,
  priority: JobTaskPriority,
  /** Null works in a scratch folder. With `repositories`, null until its workspace is ready. */
  projectId: Schema.NullOr(ProjectId),
  /** One of the project's worktrees; null is the project's own folder. */
  workspacePath: Schema.NullOr(TrimmedNonEmptyString),
  /** Cloned into a workspace of its own before it starts. */
  repositories: Schema.Array(TaskRepositoryInput),
  workspaceId: Schema.NullOr(TaskWorkspaceId),
  /** The memory it is expected to need. */
  weightBytes: NonNegativeInt,
  /** The most memory it was seen using. */
  peakBytes: Schema.NullOr(NonNegativeInt),
  dependsOn: Schema.Array(JobTaskId),
  /** The agent and model; null follows the project. */
  modelSelection: Schema.NullOr(ModelSelection),
  threadId: Schema.NullOr(ThreadId),
  attempts: NonNegativeInt,
  /** Stops in `checking` until someone passes or rejects the result. */
  needsCheck: Schema.Boolean,
  /** Set while it finishes its current step before it pauses. */
  pausing: Schema.NullOr(Schema.Literals(["asked", "memory"])),
  /** In `waiting_for_user`: a question in its thread, or Eir could not get it going again. */
  needs: Schema.NullOr(Schema.Literals(["answer", "help"])),
  /** Only while it waits in line. */
  wait: Schema.NullOr(JobTaskWait),
  createdAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  /** The last time something new came from its agent. */
  lastProgressAt: Schema.NullOr(IsoDateTime),
  lastCheck: Schema.NullOr(JobTaskCheck),
  /** Set on an offer nobody asked for: where it came from. It runs only once the user takes it. */
  suggestion: Schema.optionalKey(Schema.String),
  /** Sub agents of this task the user may talk to; the others are only watched. */
  steppedIn: Schema.optionalKey(Schema.Array(ThreadId)),
});
export type JobTask = typeof JobTask.Type;

export const JobTaskChange = Schema.Struct({
  taskId: JobTaskId,
  /** Null when it was added. */
  from: Schema.NullOr(JobTaskState),
  to: JobTaskState,
  reason: Schema.String,
  by: JobActor,
  at: IsoDateTime,
});
export type JobTaskChange = typeof JobTaskChange.Type;

export const JobsSnapshot = Schema.Struct({
  /** True after "Stop everything", until the user lets tasks start again. */
  held: Schema.Boolean,
  /** Open jobs, oldest first. */
  jobs: Schema.Array(Job),
  /** Their tasks, in the order they stand in line. */
  tasks: Schema.Array(JobTask),
  settledCount: NonNegativeInt,
  /** When the Chief next looks over the tasks; null while no round is coming. */
  nextRoundAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type JobsSnapshot = typeof JobsSnapshot.Type;

export const JobsReadInput = Schema.Struct({ jobId: JobId });
export type JobsReadInput = typeof JobsReadInput.Type;

export const JobDetail = Schema.Struct({
  job: Job,
  tasks: Schema.Array(
    Schema.Struct({
      ...JobTask.fields,
      details: Schema.String,
      /** Every stall check, oldest first. */
      checks: Schema.Array(JobTaskCheck),
    }),
  ),
  /** Oldest first. */
  changes: Schema.Array(JobTaskChange),
});
export type JobDetail = typeof JobDetail.Type;

export const JobsSettledInput = Schema.Struct({
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(200))),
  /** Only jobs settled before this time, for the next page. */
  before: Schema.optionalKey(IsoDateTime),
});
export type JobsSettledInput = typeof JobsSettledInput.Type;

export const JobsSettled = Schema.Struct({
  /** Last settled first. */
  jobs: Schema.Array(Job),
  tasks: Schema.Array(JobTask),
});
export type JobsSettled = typeof JobsSettled.Type;

export const JobTaskInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  details: Schema.String.check(Schema.isMaxLength(100_000)).annotate({
    description: "Everything the agent needs to start without asking.",
  }),
  kind: Schema.optionalKey(JobTaskKind),
  priority: Schema.optionalKey(JobTaskPriority),
  projectId: Schema.optionalKey(ProjectId),
  workspacePath: Schema.optionalKey(TrimmedNonEmptyString),
  repositories: Schema.optionalKey(
    Schema.Array(TaskRepositoryInput)
      .check(Schema.isMinLength(1), Schema.isMaxLength(12))
      .annotate({ description: "Clone these into a new folder for the task, not `projectId`." }),
  ),
  weightBytes: Schema.optionalKey(
    PositiveInt.annotate({
      description: "Memory it needs. Omit to use what this kind used before.",
    }),
  ),
  key: Schema.optionalKey(
    TrimmedNonEmptyString.annotate({ description: "Name for `dependsOn` of later tasks here." }),
  ),
  dependsOn: Schema.optionalKey(
    Schema.Array(TrimmedNonEmptyString).annotate({ description: "Task ids or earlier `key`s." }),
  ),
  modelSelection: Schema.optionalKey(ModelSelection),
  needsCheck: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Hold in `checking` until passed or rejected." }),
  ),
  needsApproval: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Wait for the user's yes before it starts." }),
  ),
  source: Schema.optionalKey(JobTaskSource),
  suggestion: Schema.optionalKey(
    Schema.String.annotate({
      description: "Offer it, don't queue it: where the idea came from.",
    }),
  ),
});
export type JobTaskInput = typeof JobTaskInput.Type;

export const JobsAddInput = Schema.Struct({
  /** An existing job; otherwise a new one is made. */
  jobId: Schema.optionalKey(JobId),
  /** The new job's title; the first task's when omitted. */
  title: Schema.optionalKey(TrimmedNonEmptyString),
  summary: Schema.optionalKey(Schema.String),
  tasks: Schema.Array(JobTaskInput).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
export type JobsAddInput = typeof JobsAddInput.Type;

export const JobsAddResult = Schema.Struct({ jobId: JobId, taskIds: Schema.Array(JobTaskId) });
export type JobsAddResult = typeof JobsAddResult.Type;

export const JobsReorderInput = Schema.Struct({
  taskId: JobTaskId,
  priority: Schema.optionalKey(JobTaskPriority),
  /** Stands right before this task and takes its priority; null goes to the end. */
  beforeTaskId: Schema.optionalKey(Schema.NullOr(JobTaskId)),
});
export type JobsReorderInput = typeof JobsReorderInput.Type;

export const JobTaskAction = Schema.Literals([
  "pause",
  "resume",
  "retry",
  "cancel",
  "pass",
  "reject",
  "approve",
  /** Saves `reason` as an instruction the task's next agent reads. */
  "note",
  /** These take one task and the `threadId` of one of its sub agents. */
  "step_in",
  "step_out",
  "restart_agent",
  "hand_over_agent",
]);
export type JobTaskAction = typeof JobTaskAction.Type;

const ACTION_STATES: Readonly<Record<JobTaskAction, ReadonlyArray<JobTaskState>>> = {
  pause: ["queued", "retrying", "allocated", "running", "waiting_for_user"],
  resume: ["paused"],
  retry: ["failed", "cancelled"],
  cancel: [
    "planned",
    "waiting_for_approval",
    "queued",
    "allocated",
    "running",
    "checking",
    "waiting_for_user",
    "paused",
    "retrying",
    "failed",
  ],
  pass: ["checking"],
  reject: ["checking"],
  approve: ["waiting_for_approval"],
  note: ["planned", "waiting_for_approval", "queued", "retrying", "paused", "failed", "cancelled"],
  // Any state: its sub agents stay read-only while the task is listed.
  step_in: JobTaskState.literals,
  step_out: JobTaskState.literals,
  restart_agent: ["running", "checking", "waiting_for_user"],
  hand_over_agent: ["running", "checking", "waiting_for_user"],
};

/** Whether an action applies to a task now; clients offer only those. */
export const jobTaskCan = (
  task: Pick<JobTask, "state" | "pausing" | "needs">,
  action: JobTaskAction,
) => {
  if (action === "resume" && (task.pausing !== null || task.needs === "help")) return true;
  if (action === "pause" && task.pausing !== null) return false;
  return ACTION_STATES[action].includes(task.state);
};

export const JobsControlInput = Schema.Struct({
  taskIds: Schema.Array(JobTaskId).check(Schema.isMinLength(1)),
  action: JobTaskAction,
  /** Saved with the change. After `reject`, `retry` or `note` the agent reads it too. */
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  /** The sub agent a `step_in`, `step_out`, `restart_agent` or `hand_over_agent` is about. */
  threadId: Schema.optionalKey(ThreadId),
  /** The agent that takes over with `hand_over_agent`. */
  modelSelection: Schema.optionalKey(ModelSelection),
});
export type JobsControlInput = typeof JobsControlInput.Type;

export class JobsError extends Schema.TaggedError<JobsError>()("JobsError", {
  message: TrimmedNonEmptyString,
  cause: Schema.optional(Schema.Defect()),
}) {}
