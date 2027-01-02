import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  canMoveJobTask,
  Job,
  type JobActor,
  type JobDetail,
  JobId,
  type JobsAddInput,
  type JobsAddResult,
  type JobsControlInput,
  JobsError,
  type JobsReadInput,
  type JobsReorderInput,
  type JobsSettled,
  type JobsSettledInput,
  type JobsSnapshot,
  type JobStallCause,
  JobTask,
  JobTaskChange,
  JobTaskCheck,
  JobTaskId,
  type JobTaskState,
  type JobTaskWait,
  jobTaskCan,
} from "@t3tools/contracts/jobs";
import type { TaskRepositoryInput, TaskWorkspace } from "@t3tools/contracts/taskWorkspaces";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as MeetingService from "../meetings/MeetingService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskWorkspaceService from "../taskWorkspaces/TaskWorkspaceService.ts";
import * as JobAgents from "./JobAgents.ts";
import * as JobProcesses from "./JobProcesses.ts";
import {
  chooseNext,
  FIRST_WEIGHTS,
  holdsMemory,
  isInLine,
  learnWeight,
  leastImportant,
  lineOf,
  openDependencies,
} from "./jobQueue.ts";
import * as MemoryGate from "./MemoryGate.ts";
import { StallAdvisor } from "./StallAdvisor.ts";
import {
  allowedStallAction,
  classifyStall,
  nextStallAction,
  type StallFinding,
  stallMessage,
} from "./stallCheck.ts";
import {
  type AgentStep,
  awakeSince,
  backgroundStep,
  noteStep,
  silentStep,
  startProgress,
  type TaskProgress,
} from "./taskProgress.ts";
import { taskPrompt } from "./taskPrompt.ts";

const MEASURE_EVERY_MS = 15_000;
const SAVE_PROGRESS_EVERY_MS = 60_000;
const CRITICAL_FOR_MS = 30_000;
/** A memory pause that has not ended its step by then is forced. */
const PAUSE_STUCK_MS = 2 * 60_000;
const ADVISOR_WAIT = "5 minutes";
const SETTLED_PAGE = 50;
/** How much of the stall time a command has to do nothing before it counts as hung. */
const IDLE_SHARE = 0.9;
/** How long `workspaceFor` waits for clones before it answers that they still run. */
const CLONE_WAIT = "40 seconds";
const WORKSPACE_TITLE_CHARS = 200;
/** Processor time below this share of the time passed is a command that only waits. */
const BUSY_SHARE = 0.002;

/**
 * The queue of jobs. Every change of a task goes through one lock and the table of moves, is saved
 * with its time and reason, and survives a restart. Agents run through `JobAgents`.
 */
export class JobService extends Context.Service<
  JobService,
  {
    /** Open jobs with their tasks, in line order. */
    readonly list: Effect.Effect<JobsSnapshot, JobsError>;
    readonly subscribe: () => Stream.Stream<JobsSnapshot, JobsError>;
    /** One job with full details, stall checks and every state change. */
    readonly read: (input: JobsReadInput) => Effect.Effect<JobDetail, JobsError>;
    readonly settled: (input: JobsSettledInput) => Effect.Effect<JobsSettled, JobsError>;
    /** Tasks an agent takes from an email, or from an undecided meeting task, wait for the user. */
    readonly add: (
      input: JobsAddInput,
      by: Exclude<JobActor, "eir">,
    ) => Effect.Effect<JobsAddResult, JobsError>;
    readonly reorder: (input: JobsReorderInput) => Effect.Effect<void, JobsError>;
    /** Applies to all tasks or to none. Only the user approves. */
    readonly control: (
      input: JobsControlInput,
      by: Exclude<JobActor, "eir">,
    ) => Effect.Effect<void, JobsError>;
    /** Running tasks pause after their current step, and nothing starts until `startAgain`. */
    readonly stopAll: Effect.Effect<void, JobsError>;
    /**
     * The folder of the task whose lead is `threadId`, cloning `repositories` into a new one the
     * first time. Answers while it still clones, so ask again until it is ready.
     */
    readonly workspaceFor: (input: {
      readonly threadId: ThreadId;
      readonly repositories: ReadonlyArray<TaskRepositoryInput>;
    }) => Effect.Effect<TaskWorkspace, JobsError>;
    readonly startAgain: Effect.Effect<void, JobsError>;
    /** Fails for a task's sub agent the user has not stepped into: only its task lead directs it. */
    readonly refuseWatched: (threadId: ThreadId) => Effect.Effect<void, JobsError>;
    /** When the Chief's next round comes, shown to clients. */
    readonly noteRound: (at: string | null) => Effect.Effect<void>;
  }
>()("t3/jobs/JobService") {}

const StoredTask = Schema.Struct({
  ...JobTask.fields,
  position: Schema.Number,
  overtaken: Schema.Number,
  /** How often it got an agent; names the requests of each start. */
  starts: Schema.Number,
  /** Goes on in its thread instead of a new one. */
  continues: Schema.Boolean,
  /** Told to the agent at the next start. */
  note: Schema.NullOr(Schema.String),
  /** Paused by `stopAll`. */
  heldBack: Schema.Boolean,
});
type StoredTask = typeof StoredTask.Type;

const rowsOf = <T, E>(schema: Schema.Codec<T, E>) =>
  Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ value: Schema.fromJsonString(schema) })));
const decodeTasks = rowsOf(StoredTask);
const decodeJobs = rowsOf(Job);
const decodeChanges = rowsOf(JobTaskChange);
const decodeChecks = rowsOf(JobTaskCheck);
const encodeTask = Schema.encodeEffect(Schema.fromJsonString(StoredTask));
const encodeJob = Schema.encodeEffect(Schema.fromJsonString(Job));
const encodeChange = Schema.encodeEffect(Schema.fromJsonString(JobTaskChange));
const encodeCheck = Schema.encodeEffect(Schema.fromJsonString(JobTaskCheck));

const isJobsError = Schema.is(JobsError);
const isJobAgentError = Schema.is(JobAgents.JobAgentError);
const failWith = (message: string) => (cause: unknown) =>
  isJobsError(cause) ? cause : new JobsError({ message, cause });
const refuse = (message: string) => new JobsError({ message });

const publicTask = (task: StoredTask, wait: JobTaskWait | null): JobTask => {
  const {
    position: _p,
    overtaken: _o,
    starts: _s,
    continues: _c,
    note: _n,
    heldBack: _h,
    ...rest
  } = task;
  return { ...rest, wait };
};

const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
const hasAgent = (task: Pick<JobTask, "state">) =>
  task.state === "running" || task.state === "waiting_for_user";

/** What is known about a task's agent while it runs; gone after a restart, like the agent. */
interface Live {
  progress: TaskProgress;
  savedAt: number;
  checkedAt: number;
  asking: boolean;
  /** It gave a first sign since it was started. */
  begun: boolean;
  commandCpuMs: number | null;
  /** Null until its commands could be measured. */
  busyAt: number | null;
  processSeen: boolean;
  processGone: boolean;
}

/** A start that has not come to an agent yet. */
interface Launching {
  at: number;
  checkedAt: number;
  cloning: boolean;
}

/** Tasks that need about the same memory. A task's own workspace is a new project each time. */
const weightScope = ({
  projectId,
  repositories,
}: Pick<JobTask, "projectId" | "repositories">): string =>
  repositories.length === 0
    ? (projectId ?? "")
    : repositories
        .map(({ source }) => source)
        .toSorted()
        .join("\n");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scheduler = yield* Scheduler.Scheduler;
  const meetings = yield* MeetingService.MeetingService;
  const agents = yield* JobAgents.JobAgents;
  const processes = yield* JobProcesses.JobProcesses;
  const gate = yield* MemoryGate.MemoryGate;
  const workspaces = yield* TaskWorkspaceService.TaskWorkspaceService;
  const advise = yield* StallAdvisor;

  const changes = yield* PubSub.sliding<void>(1);
  const lock = yield* Semaphore.make(1);
  // One fiber per task and purpose. Never await one of them while holding the lock from itself.
  const starts = yield* FiberMap.make<JobTaskId>();
  const followers = yield* FiberMap.make<JobTaskId>();
  const stops = yield* FiberMap.make<JobTaskId>();
  const fixes = yield* FiberMap.make<JobTaskId>();
  const live = new Map<JobTaskId, Live>();
  const launching = new Map<JobTaskId, Launching>();
  const memoryWaits = new Map<JobTaskId, string | null>();
  // Work starts only after the first look, which settles what a restart left behind.
  let ready = false;
  let previousLookAt: number | null = null;
  let awakeAt = yield* Clock.currentTimeMillis;
  let measuredAt = Number.NEGATIVE_INFINITY;
  let criticalSince: number | null = null;
  const memoryPausedAt = new Map<JobTaskId, number>();
  // Most looks change nothing, and then nobody has to read the queue again.
  let dirty = false;

  const taskRows = <E>(rows: Effect.Effect<ReadonlyArray<unknown>, E>) =>
    rows.pipe(
      Effect.flatMap(decodeTasks),
      Effect.map((decoded) => decoded.map(({ value }) => value)),
    );
  const openTasks = taskRows(sql`
    SELECT task_json AS "value" FROM job_tasks
    WHERE job_id IN (SELECT job_id FROM jobs WHERE settled_at IS NULL)
  `).pipe(Effect.map((tasks) => tasks.toSorted((left, right) => left.position - right.position)));
  const findTask = Effect.fnUntraced(function* (id: JobTaskId) {
    return (yield* taskRows(
      sql`SELECT task_json AS "value" FROM job_tasks WHERE task_id = ${id}`,
    ))[0];
  });
  const isHeld = sql`SELECT held_at FROM job_queue_hold`.pipe(
    Effect.map((rows) => rows.length > 0),
  );
  const findJob = Effect.fnUntraced(function* (id: JobId) {
    const rows = yield* sql`SELECT job_json AS "value" FROM jobs WHERE job_id = ${id}`.pipe(
      Effect.flatMap(decodeJobs),
    );
    return rows[0]?.value;
  });
  /** The finished tasks among `tasks` and what they depend on, also in jobs that are over. */
  const doneAmong = Effect.fnUntraced(function* (tasks: ReadonlyArray<StoredTask>) {
    const ids = [...new Set(tasks.flatMap(({ dependsOn }) => dependsOn))];
    if (ids.length === 0) return new Set<JobTaskId>();
    const rows = yield* sql<{ readonly id: JobTaskId }>`
      SELECT task_id AS "id" FROM job_tasks WHERE state = 'done' AND ${sql.in("task_id", ids)}
    `;
    return new Set(rows.map(({ id }) => id));
  });

  const saveTask = Effect.fnUntraced(function* (task: StoredTask) {
    dirty = true;
    const json = yield* encodeTask(task);
    yield* sql`
      UPDATE job_tasks SET state = ${task.state}, task_json = ${json} WHERE task_id = ${task.id}
    `;
    return task;
  });
  const saveJob = Effect.fnUntraced(function* (job: Job) {
    dirty = true;
    const json = yield* encodeJob(job);
    yield* sql`
      INSERT INTO jobs (job_id, created_at, settled_at, job_json)
      VALUES (${job.id}, ${job.createdAt}, ${job.settledAt}, ${json})
      ON CONFLICT (job_id) DO UPDATE SET settled_at = excluded.settled_at, job_json = excluded.job_json
    `;
  });
  const saveChange = Effect.fnUntraced(function* (jobId: JobId, change: JobTaskChange) {
    const json = yield* encodeChange(change);
    yield* sql`INSERT INTO job_task_changes (job_id, change_json) VALUES (${jobId}, ${json})`;
  });
  const settleJob = Effect.fnUntraced(function* (jobId: JobId) {
    const job = yield* findJob(jobId);
    if (job === undefined) return;
    const open = yield* sql`
      SELECT task_id FROM job_tasks
      WHERE job_id = ${jobId} AND state NOT IN ('done', 'cancelled') LIMIT 1
    `;
    const settles = open.length === 0;
    if (settles === (job.settledAt !== null)) return;
    yield* saveJob({ ...job, settledAt: settles ? iso(yield* Clock.currentTimeMillis) : null });
  });

  /** The only way a task changes its state. */
  const move = Effect.fn("JobService.move")(function* (
    task: StoredTask,
    to: JobTaskState,
    input: { readonly reason: string; readonly by: JobActor; readonly patch?: Partial<StoredTask> },
  ) {
    if (!canMoveJobTask(task.state, to)) {
      return yield* refuse(`"${task.title}" can't go from ${task.state} to ${to}.`);
    }
    const at = iso(yield* Clock.currentTimeMillis);
    const moved: StoredTask = {
      ...task,
      needs: null,
      pausing: null,
      ...input.patch,
      state: to,
      reason: input.reason,
      stateSince: at,
      startedAt: to === "running" ? (task.startedAt ?? at) : task.startedAt,
      finishedAt: to === "done" || to === "failed" || to === "cancelled" ? at : null,
    };
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* saveTask(moved);
        yield* saveChange(task.jobId, {
          taskId: task.id,
          from: task.state,
          to,
          reason: input.reason,
          by: input.by,
          at,
        });
        yield* settleJob(task.jobId);
      }),
    );
    if (to !== "allocated") launching.delete(task.id);
    if (!holdsMemory(moved)) {
      live.delete(task.id);
      memoryPausedAt.delete(task.id);
      yield* gate.release(task.id);
    }
    yield* Effect.annotateCurrentSpan({
      "job.task_id": task.id,
      "job.from": task.state,
      "job.to": to,
    });
    return moved;
  });

  let nextRoundAt: string | null = null;

  const publish = Effect.suspend(() => {
    if (!dirty) return Effect.void;
    dirty = false;
    return Effect.asVoid(PubSub.publish(changes, undefined));
  });
  /** Runs one change alone, then tells the subscribers. */
  const change = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lock.withPermit(effect.pipe(Effect.ensuring(publish)));
  const newKey = (task: StoredTask, what: string) =>
    Effect.map(random.uuidV4(), (id) => `job-${task.id}-${what}-${id}`);

  /** For work nobody waits for: failures are logged and the next look tries again. */
  const quietly = <E, R>(what: string, task: StoredTask, effect: Effect.Effect<void, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(`Job task: ${what} failed`, { taskId: task.id, cause }),
      ),
    );

  const stopAgent = Effect.fnUntraced(function* (
    task: StoredTask,
    gently: boolean,
    reason: string,
    team = false,
  ) {
    if (task.threadId === null) return;
    const key = yield* newKey(task, "stop");
    yield* FiberMap.run(
      stops,
      task.id,
      quietly("stop", task, agents.stop({ key, threadId: task.threadId, gently, reason, team })),
    );
  });
  /** Lets the current step end; the follower then moves the task to `paused`. */
  const pauseAfterStep = Effect.fnUntraced(function* (
    task: StoredTask,
    pausing: "asked" | "memory",
    patch: Partial<StoredTask> = {},
  ) {
    yield* saveTask({ ...task, pausing, ...patch });
    // An agent that waits for the user has no step that could end.
    yield* stopAgent(task, task.state === "running", "Paused in the job queue");
  });

  // Something new came.
  const noteProgress = Effect.fn("JobService.noteProgress")(function* (id: JobTaskId, at: number) {
    const task = yield* findTask(id);
    if (task === undefined || !hasAgent(task)) return;
    const { lastCheck } = task;
    const helped = lastCheck !== null && lastCheck.helped === null;
    const next = {
      ...task,
      lastProgressAt: iso(at),
      lastCheck: helped ? { ...lastCheck, helped: true } : lastCheck,
    };
    if (helped) yield* saveHelped(id, next.lastCheck);
    if (task.state === "waiting_for_user" && live.get(id)?.asking !== true) {
      yield* move(next, "running", {
        reason: "The agent goes on.",
        by: "eir",
        patch: { pausing: task.pausing },
      });
    } else {
      yield* saveTask(next);
    }
  });
  const saveHelped = Effect.fnUntraced(function* (id: JobTaskId, check: JobTaskCheck | null) {
    if (check === null) return;
    const json = yield* encodeCheck(check);
    yield* sql`
      UPDATE job_task_checks SET check_json = ${json}
      WHERE sequence = (SELECT MAX(sequence) FROM job_task_checks WHERE task_id = ${id})
    `;
  });

  const onStep = Effect.fnUntraced(function* (id: JobTaskId, step: AgentStep) {
    const state = live.get(id);
    if (state === undefined) return;
    state.begun = true;
    const now = yield* Clock.currentTimeMillis;
    const before = state.progress.lastProgressAt;
    state.progress = noteStep(state.progress, step, now);
    if (state.progress.lastProgressAt === before) return;
    // Text streams in many times a second; only the first news after a check has to be saved now.
    if (now - state.savedAt < SAVE_PROGRESS_EVERY_MS && state.checkedAt <= state.savedAt) return;
    state.savedAt = now;
    yield* change(noteProgress(id, now));
  });

  const onReport = Effect.fnUntraced(function* (id: JobTaskId, report: JobAgents.JobAgentReport) {
    if (report.type === "step") return yield* onStep(id, report.step);
    const state = live.get(id);
    const asking = report.type === "asking";
    if (state !== undefined && state.asking !== asking) {
      state.asking = asking;
      state.begun = true;
      // The answer is news; only being told again that it runs is not.
      state.progress = { ...state.progress, lastProgressAt: yield* Clock.currentTimeMillis };
    }
    yield* change(
      Effect.gen(function* () {
        const task = yield* findTask(id);
        if (task === undefined) return;
        const patch = { pausing: task.pausing };
        if (asking && task.state === "running") {
          yield* move(task, "waiting_for_user", {
            reason: "The agent asks something.",
            by: "eir",
            patch: { ...patch, needs: "answer" },
          });
        } else if (!asking && task.state === "waiting_for_user") {
          yield* move(task, "running", { reason: "The agent goes on.", by: "eir", patch });
        }
      }),
    );
  });

  const learn = Effect.fnUntraced(function* (task: StoredTask) {
    if (task.peakBytes === null) return;
    const project = weightScope(task);
    const weight = learnWeight(yield* knownWeight(project, task.kind), task.peakBytes);
    yield* sql`
      INSERT INTO job_weights (project_id, kind, weight_bytes)
      VALUES (${project}, ${task.kind}, ${weight})
      ON CONFLICT (project_id, kind) DO UPDATE SET weight_bytes = excluded.weight_bytes
    `;
  });
  const knownWeight = Effect.fnUntraced(function* (project: string, kind: string) {
    const rows = yield* sql<{ readonly weight: number }>`
      SELECT weight_bytes AS "weight" FROM job_weights
      WHERE project_id = ${project} AND kind = ${kind}
    `;
    return rows[0]?.weight ?? null;
  });

  const onOutcome = Effect.fn("JobService.onOutcome")(function* (
    id: JobTaskId,
    outcome: JobAgents.JobAgentOutcome,
  ) {
    yield* change(
      Effect.gen(function* () {
        const task = yield* findTask(id);
        if (task === undefined || !hasAgent(task)) return;
        const by = "eir" as const;
        switch (outcome.type) {
          case "finished": {
            // A lead that only waited on sub agents ends its turn; stopping them finishes nothing.
            if (task.heldBack && task.pausing !== null) {
              yield* move(task, "paused", { reason: "Paused.", by });
              return;
            }
            const checking = yield* move(task, "checking", { reason: "The agent finished.", by });
            yield* learn(task);
            if (!task.needsCheck) yield* move(checking, "done", { reason: "Finished.", by });
            return;
          }
          case "missing":
            yield* move(task, "failed", { reason: "Its thread no longer exists.", by });
            return;
          case "stopped": {
            if (task.pausing !== "memory") {
              const reason = task.pausing === null ? "Its agent was stopped." : "Paused.";
              yield* move(task, "paused", { reason, by });
              return;
            }
            const reason = "Memory ran low. It goes on when there is room.";
            yield* move(yield* move(task, "paused", { reason, by }), "queued", { reason, by });
            return;
          }
          case "failed":
            if (outcome.stall === null) {
              yield* move(task, "failed", { reason: outcome.reason, by });
            } else if (task.pausing !== null) {
              yield* move(task, "paused", { reason: outcome.reason, by });
            } else if (task.needs !== "help") {
              const running =
                task.state === "running"
                  ? task
                  : yield* move(task, "running", { reason: outcome.reason, by });
              yield* FiberMap.run(
                fixes,
                id,
                quietly("stall check", running, investigate(running, outcome)),
              );
            }
        }
      }),
    );
    yield* pump;
  });

  const newLive = (now: number, begun: boolean): Live => ({
    progress: startProgress(now),
    savedAt: now,
    checkedAt: now,
    asking: false,
    begun,
    commandCpuMs: null,
    busyAt: null,
    processSeen: false,
    processGone: false,
  });

  const follow: (task: StoredTask) => Effect.Effect<void> = Effect.fnUntraced(function* (task) {
    const { threadId } = task;
    if (threadId === null) return;
    // After a restart nobody knows what it showed before, so it gets the benefit of the doubt.
    if (!live.has(task.id)) live.set(task.id, newLive(yield* Clock.currentTimeMillis, true));
    yield* FiberMap.run(
      followers,
      task.id,
      quietly(
        "follow",
        task,
        agents
          .follow(threadId, (report) => quietly("report", task, onReport(task.id, report)))
          .pipe(Effect.flatMap((outcome) => onOutcome(task.id, outcome))),
      ),
      { onlyIfMissing: true },
    );
  });

  const promptOf = Effect.fnUntraced(function* (task: StoredTask, continues: boolean) {
    const [row] = yield* sql<{ readonly details: string }>`
      SELECT details FROM job_tasks WHERE task_id = ${task.id}
    `;
    return taskPrompt({
      task,
      details: row?.details ?? "",
      continues,
      triedBefore: task.attempts > 1,
      note: task.note,
    });
  });

  /** The project of the task's own workspace. Goes on with the folder of an earlier attempt. */
  const prepareWorkspace = Effect.fn("JobService.prepareWorkspace")(
    function* (task: StoredTask) {
      const patch = (fields: Partial<StoredTask>) =>
        change(
          Effect.gen(function* () {
            const current = yield* findTask(task.id);
            if (current !== undefined) yield* saveTask({ ...current, ...fields });
          }),
        );
      const before =
        task.workspaceId === null
          ? undefined
          : (yield* workspaces.list).workspaces.find(({ id }) => id === task.workspaceId);
      let id = before?.id;
      if (id === undefined || before?.status === "missing") {
        ({ id } = yield* workspaces.start({
          title: task.title.slice(0, WORKSPACE_TITLE_CHARS).trim(),
          repositories: task.repositories,
        }));
        // Known before the clones are there, so a restart does not make a second folder.
        yield* patch({ workspaceId: id });
      } else if (before?.status === "failed") {
        yield* workspaces.startRetry(id);
      }
      const settled = yield* workspaces.subscribe().pipe(
        Stream.map((snapshot) => snapshot.workspaces.find((workspace) => workspace.id === id)),
        Stream.filter((workspace) => workspace?.status !== "cloning"),
        Stream.runHead,
      );
      const workspace = Option.getOrUndefined(settled);
      if (workspace?.status !== "ready" || workspace.projectId === null) {
        return yield* new JobAgents.JobAgentError({
          reason: `Couldn't prepare the workspace: ${workspace?.error ?? "its folder is gone."}`,
        });
      }
      yield* patch({ projectId: workspace.projectId });
      return workspace.projectId;
    },
    Effect.catchTags({
      TaskWorkspacesError: (cause) =>
        Effect.fail(
          new JobAgents.JobAgentError({
            reason: `Couldn't prepare the workspace: ${cause.message}`,
            cause,
          }),
        ),
    }),
  );

  const runStart = Effect.fn("JobService.runStart")(function* (
    task: StoredTask,
    threadId: ThreadId,
  ) {
    const key = `job-${task.id}-${task.starts}`;
    const continues = task.continues && (yield* agents.exists(threadId));
    let { projectId } = task;
    if (task.repositories.length > 0 && !continues) {
      const began = launching.get(task.id);
      if (began !== undefined) began.cloning = true;
      projectId = yield* prepareWorkspace(task);
      const current = yield* findTask(task.id);
      // Paused or cancelled while it was cloned.
      if (current?.state !== "allocated" || current.starts !== task.starts) return;
      const now = yield* Clock.currentTimeMillis;
      launching.set(task.id, { at: now, checkedAt: now, cloning: false });
    }
    const text = yield* promptOf(task, continues);
    const { modelSelection } = task;
    yield* continues
      ? agents.send({ key, threadId, text, modelSelection })
      : agents.start({
          key,
          threadId,
          projectId,
          workspacePath: task.workspacePath,
          title: task.title,
          text,
          modelSelection,
        });
  });

  const launch = Effect.fnUntraced(function* (task: StoredTask, threadId: ThreadId) {
    const now = yield* Clock.currentTimeMillis;
    launching.set(task.id, { at: now, checkedAt: now, cloning: false });
    yield* FiberMap.run(
      starts,
      task.id,
      runStart(task, threadId).pipe(
        Effect.as(null),
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
          const error = Cause.squash(cause);
          return Effect.logWarning("Job task: start failed", { taskId: task.id, cause }).pipe(
            Effect.as(isJobAgentError(error) ? error.reason : "Its agent couldn't start."),
          );
        }),
        Effect.flatMap((problem) =>
          change(
            Effect.gen(function* () {
              const current = yield* findTask(task.id);
              if (current?.state === "allocated" && current.starts === task.starts) {
                if (problem !== null) {
                  yield* move(current, "failed", { reason: problem, by: "eir" });
                  return;
                }
                const reason = "Its agent started.";
                const now = yield* Clock.currentTimeMillis;
                const patch = { note: null, lastProgressAt: iso(now) };
                live.set(task.id, newLive(now, false));
                yield* follow(yield* move(current, "running", { reason, by: "eir", patch }));
              } else if (problem === null) {
                // Paused or cancelled while it was starting.
                yield* stopAgent(task, false, "The task was paused or cancelled");
              }
            }),
          ),
        ),
        (start) => quietly("start", task, start),
      ),
    );
  });

  /** Starts what may start. */
  const pump: Effect.Effect<void> = Effect.gen(function* () {
    if (!ready || (yield* isHeld)) return;
    while (true) {
      const open = yield* openTasks;
      const done = yield* doneAmong(open);
      const waiting: Array<StoredTask> = [];
      for (const task of lineOf(open)) {
        // An earlier start or stop of the same task has to end first.
        const busy =
          (yield* FiberMap.has(starts, task.id)) || (yield* FiberMap.has(stops, task.id));
        if (!busy && openDependencies(task, done).length === 0) waiting.push(task);
      }
      const waitedBefore = [...memoryWaits].join();
      memoryWaits.clear();
      const fits = new Set<number>();
      // A task that waits for the user frees nothing soon, so it is not waited for.
      const alone = !open.some(({ state }) => state === "running" || state === "allocated");
      for (const weight of new Set(waiting.map(({ weightBytes }) => weightBytes))) {
        const { ok, reason } = yield* gate.canStart(weight, alone);
        if (ok) fits.add(weight);
        else {
          for (const task of waiting) {
            if (task.weightBytes === weight) memoryWaits.set(task.id, reason);
          }
        }
      }
      if ([...memoryWaits].join() !== waitedBefore) dirty = true;
      const { start, passed } = chooseNext({
        ready: waiting,
        fits: ({ weightBytes }) => fits.has(weightBytes),
        othersRunning: open.some(holdsMemory),
      });
      if (start === null) return;
      for (const task of passed) yield* saveTask({ ...task, overtaken: task.overtaken + 1 });
      yield* gate.reserve(start.id, start.weightBytes);
      const attempts = start.threadId === null ? start.attempts + 1 : start.attempts;
      const threadId = start.threadId ?? ThreadId.make(`job-${start.id}-${attempts}`);
      const allocated = yield* move(start, "allocated", {
        reason: "There is room for it.",
        by: "eir",
        patch: {
          threadId,
          attempts,
          continues: start.threadId !== null,
          starts: start.starts + 1,
          overtaken: 0,
        },
      });
      yield* launch(allocated, threadId);
    }
  }).pipe(
    change,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("The job queue couldn't start the next task", { cause }),
    ),
    Effect.withSpan("JobService.pump"),
  );

  const checksSince = Effect.fnUntraced(function* (id: JobTaskId, start: number) {
    const rows = yield* sql`
      SELECT check_json AS "value" FROM job_task_checks
      WHERE task_id = ${id} AND start >= ${start} ORDER BY sequence
    `.pipe(Effect.flatMap(decodeChecks));
    return rows.map(({ value }) => value);
  });

  const saveCheck = Effect.fnUntraced(function* (
    task: StoredTask,
    input: Omit<JobTaskCheck, "at" | "helped">,
  ) {
    const { lastCheck } = task;
    if (lastCheck !== null && lastCheck.helped === null) {
      yield* saveHelped(task.id, { ...lastCheck, helped: false });
    }
    const at = iso(yield* Clock.currentTimeMillis);
    const check: JobTaskCheck = { ...input, at, helped: null };
    const [saved] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO job_task_checks (task_id, start, check_json)
      VALUES (${task.id}, ${task.starts}, ${yield* encodeCheck(check)}) RETURNING sequence
    `;
    return {
      checked: yield* saveTask({ ...task, lastCheck: check }),
      sequence: saved?.sequence ?? null,
    };
  });

  /** A start that takes too long: tried again, then given up. Slow clones only get more time. */
  const investigateLaunch = Effect.fn("JobService.investigateLaunch")(function* (task: StoredTask) {
    const { threadId } = task;
    const began = launching.get(task.id);
    if (began === undefined || threadId === null) return;
    const { cloning } = began;
    const now = yield* Clock.currentTimeMillis;
    const silentMinutes = Math.floor((now - began.at) / 60_000);
    const finding: StallFinding = cloning
      ? {
          cause: "waiting_command",
          subject: null,
          finding: `Its workspace was not ready after ${silentMinutes} minutes.`,
        }
      : {
          cause: "no_start",
          subject: null,
          finding: `Its agent did not start within ${silentMinutes} minutes.`,
        };
    const action = nextStallAction({
      finding,
      checks: yield* checksSince(task.id, task.starts),
      ended: false,
      resumesItself: false,
      otherAgent: false,
    });
    const gaveUp = yield* change(
      Effect.gen(function* () {
        const current = yield* findTask(task.id);
        if (current?.state !== "allocated" || current.starts !== task.starts) return false;
        // It got further while this looked.
        if (launching.get(task.id) !== began || began.cloning !== cloning) return false;
        began.checkedAt = now;
        const { checked } = yield* saveCheck(current, {
          ...finding,
          silentMinutes,
          action,
          decidedBy: "eir",
        });
        // The same request again: it starts nothing twice.
        if (action === "restart") yield* launch(checked, threadId);
        if (action !== "ask_user") return false;
        yield* move(checked, "failed", { reason: finding.finding, by: "eir" });
        return true;
      }),
    );
    if (!gaveUp) return;
    yield* FiberMap.remove(starts, task.id);
    yield* stopAgent(task, false, "The task's agent started too late");
  });

  /** Looks at a silent task, names the cause, saves the check and does the next thing about it. */
  const investigate = Effect.fn("JobService.investigate")(function* (
    task: StoredTask,
    failure: { readonly reason: string; readonly stall: JobStallCause | null } | null,
  ) {
    const { threadId } = task;
    const state = live.get(task.id);
    if (threadId === null || state === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const seenAt = state.progress.lastProgressAt;
    const { jobStallMinutes } = yield* settings.getSettings;
    const idleMs = (jobStallMinutes ?? 10) * 60_000 * IDLE_SHARE;
    const silentMinutes = Math.max(0, Math.floor((now - Math.max(seenAt, awakeAt)) / 60_000));
    const look = yield* agents.look(threadId);
    const left = backgroundStep(state.progress);
    const background =
      look.background ?? (left === null ? null : { label: left.label, awaited: true });
    const finding: StallFinding =
      failure !== null && failure.stall !== null && look.usageLimit === null
        ? { cause: failure.stall, subject: null, finding: failure.reason }
        : classifyStall({
            silentMinutes,
            begun: state.begun,
            asking: look.asking,
            usageLimit: look.usageLimit,
            processGone: look.sessionGone || (state.processGone && !look.ended),
            repeats: state.progress.repeats,
            repeatedLabel: state.progress.repeatedLabel,
            openStep: silentStep(state.progress),
            background,
            busy: state.busyAt === null ? null : now - state.busyAt < idleMs,
            preparing: look.preparing,
          });
    const checks = yield* checksSince(task.id, task.starts);
    const other = yield* agents.otherAgent(threadId).pipe(Effect.orElseSucceed(() => null));
    const ended = look.ended;
    const resumesItself = look.usageLimit?.resumesItself === true;
    const suggested = nextStallAction({
      finding,
      checks,
      ended,
      resumesItself,
      otherAgent: other !== null,
    });
    const [row] = yield* sql<{ readonly details: string }>`
      SELECT details FROM job_tasks WHERE task_id = ${task.id}
    `;
    const decision = yield* Effect.suspend(() =>
      advise({
        task: publicTask(task, null),
        details: row?.details ?? "",
        finding,
        checks,
        suggested,
      }),
    ).pipe(
      Effect.timeout(ADVISOR_WAIT),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("The stall advisor failed", { taskId: task.id, cause }).pipe(
              Effect.as(null),
            ),
      ),
    );
    const allowed = allowedStallAction({
      cause: finding.cause,
      action: decision?.action ?? suggested,
      ended,
      resumesItself,
      background: background !== null,
    });
    const action = allowed === "hand_over" && other === null ? "restart" : allowed;

    // Saved before anything is done, so a crash in between can't repeat it unseen.
    const sequence = yield* change(
      Effect.gen(function* () {
        const current = yield* findTask(task.id);
        // It moved on by itself while someone looked.
        if (current?.state !== "running" || current.starts !== task.starts) return null;
        if (failure === null && state.progress.lastProgressAt !== seenAt) return null;
        state.checkedAt = yield* Clock.currentTimeMillis;
        const { checked, sequence } = yield* saveCheck(current, {
          ...finding,
          silentMinutes,
          action,
          decidedBy: decision === null ? "eir" : "lead",
        });
        if (action === "ask_user" || action === "pass_question") {
          yield* move(checked, "waiting_for_user", {
            reason: finding.finding,
            by: "eir",
            patch: {
              needs: action === "ask_user" ? "help" : "answer",
              pausing: current.pausing,
            },
          });
        }
        return sequence;
      }),
    );
    if (sequence === null) return;
    const send = Effect.fnUntraced(function* (
      sent: typeof action,
      modelSelection: JobTask["modelSelection"],
    ) {
      // An agent that gave no sign may never have read its task.
      const text = finding.cause === "no_start" ? promptOf(task, task.continues) : null;
      yield* agents.send({
        key: `job-${task.id}-check-${sequence}`,
        threadId,
        text: decision?.message ?? (text === null ? stallMessage(sent, finding) : yield* text),
        modelSelection,
      });
    });
    const restart = Effect.fnUntraced(function* (withOther: boolean) {
      // Its own stop must not look like the user's.
      yield* FiberMap.remove(followers, task.id);
      const current = yield* findTask(task.id);
      if (current?.state !== "running") return;
      yield* agents.forceStop({ key: `job-${task.id}-check-${sequence}-stop`, threadId });
      state.progress = { ...state.progress, openTools: new Map(), repeats: 0, repeatedLabel: null };
      state.processSeen = false;
      state.processGone = false;
      yield* send(withOther ? "hand_over" : "restart", withOther ? other : null);
      yield* change(
        Effect.gen(function* () {
          const current = yield* findTask(task.id);
          if (current === undefined || !hasAgent(current)) return;
          yield* follow(
            withOther ? yield* saveTask({ ...current, modelSelection: other }) : current,
          );
        }),
      );
    });
    const act = Effect.gen(function* () {
      switch (action) {
        case "stop_command": {
          const step = silentStep(state.progress);
          const stopped =
            step?.kind === "command" &&
            (yield* processes.stopCommand({ threadId, startedAt: step.startedAt }));
          if (stopped) return yield* send(action, null);
          if (background !== null) {
            return yield* new JobAgents.JobAgentError({
              reason: "Eir couldn't tell its process from the work in the background.",
            });
          }
          return yield* restart(false);
        }
        case "nudge":
          return yield* send(action, null);
        case "restart":
        case "hand_over":
          return yield* restart(action === "hand_over");
        default:
          return;
      }
    });
    yield* act.pipe(
      Effect.catchTags({
        JobAgentError: (error) =>
          change(
            Effect.gen(function* () {
              const current = yield* findTask(task.id);
              if (current?.state !== "running") return;
              yield* move(current, "waiting_for_user", {
                reason: `${finding.finding} ${error.reason}`,
                by: "eir",
                patch: { needs: "help", pausing: current.pausing },
              });
            }),
          ),
      }),
    );
  });

  /** Puts the fibers back that a restart or a failure took, and settles half-done moves. */
  const reconcile = Effect.gen(function* () {
    for (const task of yield* openTasks) {
      // One task that can't be read must not hold up the others.
      if (holdsMemory(task)) yield* quietly("recovery", task, reattach(task));
    }
  }).pipe(change);
  const reattach = Effect.fnUntraced(function* (task: StoredTask) {
    if (yield* FiberMap.has(starts, task.id)) return;
    if (task.state === "allocated") {
      if (task.threadId !== null && (yield* agents.exists(task.threadId))) {
        // The same request again: it starts nothing twice.
        yield* gate.reserve(task.id, task.weightBytes);
        yield* launch(task, task.threadId);
      } else {
        yield* move(task, "queued", {
          reason: "Eir restarted before its agent started.",
          by: "eir",
          patch: {
            threadId: null,
            attempts: task.continues ? task.attempts : task.attempts - 1,
          },
        });
      }
      return;
    }
    if (!live.has(task.id)) yield* gate.reserve(task.id, task.weightBytes);
    if (yield* FiberMap.has(fixes, task.id)) return;
    yield* follow(task);
    if (task.pausing !== null && !(yield* FiberMap.has(stops, task.id))) {
      yield* stopAgent(task, task.state === "running", "Paused in the job queue");
    }
  });

  const measure = Effect.fn("JobService.measure")(function* (now: number) {
    if (now - measuredAt < MEASURE_EVERY_MS || live.size === 0) return;
    const passed = now - measuredAt;
    measuredAt = now;
    const usage = yield* processes.read;
    if (usage === null) return;
    yield* change(
      Effect.gen(function* () {
        for (const task of yield* openTasks) {
          const state = live.get(task.id);
          if (state === undefined || task.threadId === null) continue;
          const used = usage.get(task.threadId);
          state.processGone = used === undefined && state.processSeen;
          if (used === undefined) continue;
          state.processSeen = true;
          const spent = Math.abs(used.commandCpuMs - (state.commandCpuMs ?? 0));
          // The first reading has nothing to compare with, so it gets the benefit of the doubt.
          if (state.commandCpuMs === null || spent > passed * BUSY_SHARE) state.busyAt = now;
          state.commandCpuMs = used.commandCpuMs;
          // What it uses already shows in the machine's free memory; only the rest is still due.
          yield* gate.reserve(task.id, Math.max(0, task.weightBytes - used.memoryBytes));
          if (used.memoryBytes > (task.peakBytes ?? 0)) {
            yield* saveTask({ ...task, peakBytes: Math.round(used.memoryBytes) });
          }
        }
      }),
    );
  });

  const checkSilent = Effect.fnUntraced(function* (now: number) {
    const { jobStallMinutes } = yield* settings.getSettings;
    if (jobStallMinutes === null) return;
    const allowedMs = jobStallMinutes * 60_000;
    for (const task of yield* openTasks) {
      const began = launching.get(task.id);
      const state = live.get(task.id);
      const check =
        task.state === "allocated" && began !== undefined
          ? { since: began.checkedAt, run: investigateLaunch(task) }
          : task.state === "running" && state !== undefined
            ? {
                since: Math.max(state.progress.lastProgressAt, state.checkedAt),
                run: investigate(task, null),
              }
            : null;
      if (check === null || now - Math.max(check.since, awakeAt) < allowedMs) continue;
      yield* FiberMap.run(fixes, task.id, quietly("stall check", task, check.run), {
        onlyIfMissing: true,
      });
    }
  });

  const easeMemory = Effect.fnUntraced(function* (now: number) {
    if (!(yield* gate.critical)) {
      criticalSince = null;
      return;
    }
    criticalSince ??= now;
    if (now - criticalSince < CRITICAL_FOR_MS) return;
    criticalSince = null;
    if ((yield* openTasks).length === 0) return;
    yield* gate.closeLeftovers;
    yield* change(
      Effect.gen(function* () {
        const open = yield* openTasks;
        const pausing = open.find((task) => task.pausing === "memory");
        if (pausing !== undefined) {
          // After a restart the wait is counted from now.
          const since = memoryPausedAt.get(pausing.id) ?? now;
          memoryPausedAt.set(pausing.id, since);
          if (now - since >= PAUSE_STUCK_MS) {
            yield* stopAgent(pausing, false, "Memory ran out and its step did not end");
          }
          return;
        }
        const task = leastImportant(open.filter((candidate) => candidate.pausing === null));
        if (task === null) return;
        memoryPausedAt.set(task.id, now);
        yield* pauseAfterStep(task, "memory");
      }),
    );
  });

  const look = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    awakeAt = awakeSince({ previousLookAt, awakeSince: awakeAt, now });
    yield* reconcile;
    ready = true;
    yield* measure(now);
    yield* checkSilent(now);
    yield* easeMemory(now);
    yield* pump;
  }).pipe(
    // From the end of a look, so a slow one does not pass for sleep.
    Effect.ensuring(
      Effect.map(Clock.currentTimeMillis, (now) => {
        previousLookAt = now;
      }),
    ),
    Effect.withSpan("JobService.look"),
  );

  const add: JobService["Service"]["add"] = Effect.fn("JobService.add")(
    function* (input, by) {
      const asksMeetings =
        by === "agent" && input.tasks.some(({ source }) => source?.type === "meeting");
      const approvedMeetingTasks = new Set(
        (asksMeetings ? (yield* meetings.list).tasks : [])
          .filter(({ status }) => status === "listed" || status === "started")
          .map(({ id }) => id),
      );
      const planFirst = by === "agent" && (yield* settings.getSettings).leadStartJobs === "ask";
      const result = yield* change(
        sql.withTransaction(
          Effect.gen(function* () {
            const at = iso(yield* Clock.currentTimeMillis);
            const existing = input.jobId === undefined ? undefined : yield* findJob(input.jobId);
            if (input.jobId !== undefined && existing === undefined) {
              return yield* refuse("That job no longer exists.");
            }
            const jobId = existing?.id ?? JobId.make(yield* random.uuidV4());
            yield* saveJob({
              ...(existing ?? {
                id: jobId,
                title: input.title ?? input.tasks[0]!.title,
                summary: input.summary ?? "",
                createdAt: at,
              }),
              settledAt: null,
            });
            const last = (yield* openTasks).at(-1)?.position ?? 0;
            const byKey = new Map<string, JobTaskId>();
            const taskIds: Array<JobTaskId> = [];
            for (const [index, task] of input.tasks.entries()) {
              const id = JobTaskId.make(yield* random.uuidV4());
              const source = task.source ?? { type: by === "user" ? "user" : "lead" };
              if (by === "agent" && source.type === "user") {
                return yield* refuse("Only the user can add a task as the user.");
              }
              if (task.workspacePath !== undefined && task.projectId === undefined) {
                return yield* refuse(`"${task.title}" names a folder but no project.`);
              }
              if (task.repositories !== undefined && task.projectId !== undefined) {
                return yield* refuse(`"${task.title}" names a project and repositories.`);
              }
              const repositories = task.repositories ?? [];
              const projectId = task.projectId ?? null;
              const dependsOn: Array<JobTaskId> = [];
              // Only what exists already can be named, so tasks never wait for each other in a ring.
              for (const name of task.dependsOn ?? []) {
                const dependency = byKey.get(name) ?? (yield* findTask(JobTaskId.make(name)))?.id;
                if (dependency === undefined) {
                  return yield* refuse(`"${task.title}" depends on an unknown task: ${name}`);
                }
                dependsOn.push(dependency);
              }
              const kind = task.kind ?? "other";
              const stored: StoredTask = {
                id,
                jobId,
                title: task.title,
                state: "planned",
                reason: "Added.",
                stateSince: at,
                source,
                kind,
                priority: task.priority ?? "normal",
                projectId,
                workspacePath: task.workspacePath ?? null,
                repositories,
                workspaceId: null,
                weightBytes:
                  task.weightBytes ??
                  (yield* knownWeight(weightScope({ projectId, repositories }), kind)) ??
                  FIRST_WEIGHTS[kind],
                peakBytes: null,
                dependsOn: [...new Set(dependsOn)],
                modelSelection: task.modelSelection ?? null,
                threadId: null,
                attempts: 0,
                needsCheck: task.needsCheck ?? false,
                pausing: null,
                needs: null,
                wait: null,
                createdAt: at,
                startedAt: null,
                finishedAt: null,
                lastProgressAt: null,
                lastCheck: null,
                position: last + index + 1,
                overtaken: 0,
                starts: 0,
                continues: false,
                note: null,
                heldBack: false,
                ...(task.suggestion === undefined ? {} : { suggestion: task.suggestion }),
              };
              yield* sql`
                INSERT INTO job_tasks (task_id, job_id, state, details, task_json)
                VALUES (${id}, ${jobId}, ${stored.state}, ${task.details}, ${yield* encodeTask(stored)})
              `;
              yield* saveChange(jobId, {
                taskId: id,
                from: null,
                to: "planned",
                reason: stored.reason,
                by,
                at,
              });
              const undecided =
                by === "agent" &&
                (source.type === "email" ||
                  (source.type === "meeting" && !approvedMeetingTasks.has(source.meetingTaskId)));
              const offered = by === "agent" && task.suggestion !== undefined;
              yield* planFirst || undecided || offered || task.needsApproval === true
                ? move(stored, "waiting_for_approval", { reason: "Waits for the user's yes.", by })
                : move(stored, "queued", { reason: "Waits in line.", by });
              if (task.key !== undefined) byKey.set(task.key, id);
              taskIds.push(id);
            }
            return { jobId, taskIds };
          }),
        ),
      );
      yield* pump;
      return result;
    },
    Effect.mapError(failWith("Couldn't add the tasks.")),
  );

  const reorder: JobService["Service"]["reorder"] = Effect.fn("JobService.reorder")(
    function* ({ taskId, priority, beforeTaskId }) {
      yield* change(
        sql.withTransaction(
          Effect.gen(function* () {
            const open = yield* openTasks;
            const task = open.find(({ id }) => id === taskId);
            if (task === undefined) return yield* refuse("That task is no longer open.");
            if (beforeTaskId === taskId) return;
            const before = open.find(({ id }) => id === beforeTaskId);
            if (beforeTaskId && before === undefined) {
              return yield* refuse("The task to go before is no longer open.");
            }
            const moved = {
              ...task,
              priority: priority ?? before?.priority ?? task.priority,
              overtaken: 0,
            };
            const others = open.filter(({ id }) => id !== taskId);
            const index =
              beforeTaskId === undefined
                ? open.indexOf(task)
                : before === undefined
                  ? others.length
                  : others.indexOf(before);
            for (const [at, current] of others.toSpliced(index, 0, moved).entries()) {
              if (current === moved || current.position !== at + 1) {
                yield* saveTask({ ...current, position: at + 1 });
              }
            }
          }),
        ),
      );
      yield* pump;
    },
    Effect.mapError(failWith("Couldn't move the task.")),
  );

  const applyAction = Effect.fnUntraced(function* (
    task: StoredTask,
    { action, reason: given }: JobsControlInput,
    by: JobActor,
  ) {
    const who = by === "user" ? "the user" : "an agent";
    const note = given?.trim() ? given.trim() : null;
    const because = (what: string) => note ?? `${what} by ${who}.`;
    switch (action) {
      case "approve":
        return yield* move(task, "queued", { reason: because("Approved"), by });
      case "note": {
        if (note === null) return yield* refuse("Write the instruction.");
        const saved = task.note === null ? note : `${task.note}\n${note}`;
        return yield* saveTask({ ...task, note: saved });
      }
      case "pause":
        return yield* hasAgent(task)
          ? pauseAfterStep(task, "asked")
          : move(task, "paused", { reason: because("Paused"), by });
      case "resume": {
        const reason = because("Resumed");
        const patch = { heldBack: false };
        if (task.state === "paused") return yield* move(task, "queued", { reason, by, patch });
        if (task.needs !== "help") {
          yield* FiberMap.remove(stops, task.id);
          return yield* saveTask({ ...task, pausing: null, ...patch });
        }
        // The old turn may still hang, so it ends before the thread goes on.
        const { threadId } = task;
        yield* FiberMap.remove(followers, task.id);
        yield* move(yield* move(task, "paused", { reason, by }), "queued", { reason, by, patch });
        if (threadId === null) return;
        const key = yield* newKey(task, "stop");
        return yield* FiberMap.run(
          stops,
          task.id,
          quietly("stop", task, agents.forceStop({ key, threadId })),
        );
      }
      case "retry":
        // A task that never started may have been waiting for a yes; a retry would skip it.
        if (
          by !== "user" &&
          task.starts === 0 &&
          (task.state === "cancelled" || task.suggestion !== undefined)
        ) {
          return yield* refuse("It never started, so only the user can bring it back.");
        }
        return yield* move(task, "retrying", {
          reason: because("Tried again"),
          by,
          patch: {
            threadId: null,
            note: note ?? task.note,
            weightBytes: Math.max(task.weightBytes, task.peakBytes ?? 0),
            heldBack: false,
          },
        });
      case "cancel": {
        yield* FiberMap.remove(fixes, task.id);
        yield* FiberMap.remove(followers, task.id);
        yield* move(task, "cancelled", { reason: because("Cancelled"), by });
        return yield* hasAgent(task)
          ? stopAgent(task, false, "The task was cancelled", true)
          : Effect.void;
      }
      case "pass":
        return yield* move(task, "done", { reason: because("Accepted"), by });
      case "reject":
        return yield* move(task, "retrying", { reason: because("Rejected"), by, patch: { note } });
      default:
        return yield* refuse("That is about one sub agent.");
    }
  });

  /** The actions on one sub agent of a task. The task lead hears of each once. */
  const controlSubAgent = Effect.fnUntraced(function* (
    { taskIds, action, threadId, modelSelection }: JobsControlInput,
    by: JobActor,
  ) {
    if (by !== "user") return yield* refuse("Only the user can do that.");
    const [taskId] = taskIds;
    if (taskId === undefined || taskIds.length > 1 || threadId === undefined) {
      return yield* refuse("Name one task and its sub agent.");
    }
    const agentError = (error: JobAgents.JobAgentError) => refuse(error.reason);
    const { title, parents } = yield* agents.subAgent(threadId).pipe(Effect.mapError(agentError));
    const named = `your sub agent "${title}" (thread ${threadId})`;
    // Saving who was stepped into is the change; `tell` is null when there was none.
    const { task, tell } = yield* change(
      Effect.gen(function* () {
        const task = yield* findTask(taskId);
        if (task === undefined || !jobTaskCan(task, action)) {
          return yield* refuse("The task can no longer take that.");
        }
        if (task.threadId === null || !parents.includes(task.threadId)) {
          return yield* refuse("That agent does not work on this task.");
        }
        if (action !== "step_in" && action !== "step_out") return { task, tell: null };
        const others = (task.steppedIn ?? []).filter((id) => id !== threadId);
        const inside = others.length !== (task.steppedIn ?? []).length;
        const wanted = action === "step_in";
        if (inside === wanted) return { task, tell: null };
        const saved = { ...task, steppedIn: wanted ? [...others, threadId] : others };
        yield* saveTask(saved);
        return {
          task: saved,
          tell: wanted
            ? `I stepped into ${named} and may direct it. Read its thread and check with me before you give it more work.`
            : `I handed ${named} back to you. You direct it again.`,
        };
      }),
    );
    let words = tell;
    if (action === "restart_agent" || action === "hand_over_agent") {
      if (action === "hand_over_agent" && modelSelection === undefined) {
        return yield* refuse("Choose the agent that takes over.");
      }
      yield* agents
        .redirect({
          key: yield* newKey(task, "agent"),
          threadId,
          text:
            action === "restart_agent"
              ? "Start again: do what you were asked from the beginning, keeping earlier work only where it is right."
              : "You take this over from another agent. Check what is done so far and finish what was asked.",
          modelSelection: action === "hand_over_agent" ? (modelSelection ?? null) : null,
        })
        .pipe(Effect.mapError(agentError));
      words = `I ${action === "restart_agent" ? "restarted" : "handed over"} ${named}. Its earlier result no longer counts; read its thread for the new one.`;
    }
    // A finished or paused lead would be started by the message.
    if (words === null || !hasAgent(task) || task.threadId === null) return;
    yield* agents
      .send({
        key: yield* newKey(task, "told"),
        threadId: task.threadId,
        text: words,
        modelSelection: null,
      })
      .pipe(Effect.catchCause((cause) => Effect.logWarning("Couldn't tell the task lead.", cause)));
  });

  const refuseWatched: JobService["Service"]["refuseWatched"] = Effect.fn(
    "JobService.refuseWatched",
  )(
    function* (threadId) {
      const { parents } = yield* agents
        .subAgent(threadId)
        .pipe(Effect.mapError((error) => refuse(error.reason)));
      if (parents.length === 0) return;
      const task = (yield* openTasks).find(
        (candidate) => candidate.threadId !== null && parents.includes(candidate.threadId),
      );
      if (task === undefined || task.steppedIn?.includes(threadId)) return;
      return yield* refuse("The task lead directs this agent. Step in first to talk to it.");
    },
    Effect.mapError(failWith("Couldn't check the agent.")),
  );

  const noteRound: JobService["Service"]["noteRound"] = (at) =>
    change(
      Effect.sync(() => {
        if (at === nextRoundAt) return;
        nextRoundAt = at;
        dirty = true;
      }),
    );

  const control: JobService["Service"]["control"] = Effect.fn("JobService.control")(
    function* (input, by) {
      if (input.action === "approve" && by !== "user") {
        return yield* refuse("Only the user can approve a task.");
      }
      if (
        input.action === "step_in" ||
        input.action === "step_out" ||
        input.action === "restart_agent" ||
        input.action === "hand_over_agent"
      ) {
        return yield* controlSubAgent(input, by);
      }
      yield* change(
        Effect.gen(function* () {
          const tasks = yield* Effect.forEach([...new Set(input.taskIds)], (id) =>
            findTask(id).pipe(
              Effect.flatMap((task) =>
                task === undefined
                  ? refuse("That task no longer exists.")
                  : jobTaskCan(task, input.action)
                    ? Effect.succeed(task)
                    : refuse(
                        `Can't ${input.action} "${task.title}": it is ${task.state.replaceAll("_", " ")}.`,
                      ),
              ),
            ),
          );
          for (const task of tasks) yield* applyAction(task, input, by);
        }),
      );
      yield* pump;
    },
    Effect.mapError(failWith("Couldn't change the task.")),
  );

  const stopAll: JobService["Service"]["stopAll"] = Effect.gen(function* () {
    dirty = true;
    const at = iso(yield* Clock.currentTimeMillis);
    yield* sql`INSERT OR IGNORE INTO job_queue_hold (held_at) VALUES (${at})`;
    for (const task of yield* openTasks) {
      const patch = { heldBack: true };
      if (task.state === "allocated") {
        yield* move(task, "paused", { reason: "Everything was stopped.", by: "user", patch });
      } else if (hasAgent(task) && task.pausing !== "asked") {
        yield* pauseAfterStep(task, "asked", patch);
      }
    }
  }).pipe(
    change,
    // Outside the lock: stopping agents reports back through it.
    Effect.andThen(
      Effect.gen(function* () {
        const threadIds = (yield* openTasks).flatMap((task) =>
          hasAgent(task) && task.threadId !== null ? [task.threadId] : [],
        );
        const key = `stop-all:${yield* random.uuidV4()}`;
        yield* agents.stopTeams({ key, threadIds });
      }),
    ),
    Effect.mapError(failWith("Couldn't stop everything.")),
    Effect.withSpan("JobService.stopAll"),
  );

  const workspaceFor: JobService["Service"]["workspaceFor"] = Effect.fn("JobService.workspaceFor")(
    function* ({ threadId, repositories }) {
      const task = (yield* openTasks).find((candidate) => candidate.threadId === threadId);
      if (task === undefined) return yield* refuse("This thread leads no open task.");
      const patch = (fields: Partial<StoredTask>) =>
        change(
          Effect.gen(function* () {
            const current = yield* findTask(task.id);
            if (current !== undefined) yield* saveTask({ ...current, ...fields });
          }),
        );
      const find = (id: TaskWorkspace["id"]) =>
        workspaces.list.pipe(
          Effect.map((snapshot) => snapshot.workspaces.find((workspace) => workspace.id === id)),
        );
      const before = task.workspaceId === null ? undefined : yield* find(task.workspaceId);
      let id = before?.id;
      if (id === undefined || before?.status === "missing") {
        if (repositories.length === 0) return yield* refuse("Name the repositories to clone.");
        ({ id } = yield* workspaces.start({
          title: task.title.slice(0, WORKSPACE_TITLE_CHARS).trim(),
          repositories,
        }));
        yield* patch({ workspaceId: id, repositories });
      } else if (before?.status === "failed") {
        yield* workspaces.startRetry(id);
      }
      yield* workspaces.subscribe().pipe(
        Stream.filter(
          (snapshot) =>
            snapshot.workspaces.find((workspace) => workspace.id === id)?.status !== "cloning",
        ),
        Stream.runHead,
        Effect.timeoutOption(CLONE_WAIT),
      );
      const workspace = yield* find(id);
      if (workspace === undefined) return yield* refuse("The workspace folder is gone.");
      return workspace;
    },
    Effect.mapError(failWith("Couldn't prepare the workspace.")),
  );

  const startAgain: JobService["Service"]["startAgain"] = Effect.gen(function* () {
    dirty = true;
    yield* sql`DELETE FROM job_queue_hold`;
    for (const task of yield* openTasks) {
      if (task.heldBack && jobTaskCan(task, "resume")) {
        yield* applyAction(task, { taskIds: [task.id], action: "resume" }, "user");
      }
    }
  }).pipe(
    change,
    Effect.andThen(pump),
    Effect.mapError(failWith("Couldn't start the queue again.")),
    Effect.withSpan("JobService.startAgain"),
  );

  const waitOf = (
    task: StoredTask,
    held: boolean,
    done: ReadonlySet<JobTaskId>,
  ): JobTaskWait | null => {
    if (!isInLine(task)) return null;
    const taskIds = openDependencies(task, done);
    if (taskIds.length > 0) return { type: "dependencies", taskIds };
    if (held) return { type: "held" };
    const reason = memoryWaits.get(task.id);
    return reason === undefined ? { type: "turn" } : { type: "memory", reason };
  };

  const list: JobService["Service"]["list"] = Effect.gen(function* () {
    const held = yield* isHeld;
    const tasks = yield* openTasks;
    const done = yield* doneAmong(tasks);
    const jobs = yield* sql`
      SELECT job_json AS "value" FROM jobs WHERE settled_at IS NULL ORDER BY created_at, rowid
    `.pipe(Effect.flatMap(decodeJobs));
    const [count] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS "count" FROM jobs WHERE settled_at IS NOT NULL
    `;
    const line = lineOf(tasks);
    return {
      held,
      jobs: jobs.map(({ value }) => value),
      tasks: [...line, ...tasks.filter((task) => !isInLine(task))].map((task) =>
        publicTask(task, waitOf(task, held, done)),
      ),
      settledCount: count?.count ?? 0,
      nextRoundAt,
    };
  }).pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read the jobs.")),
    Effect.withSpan("JobService.list"),
  );

  const subscribe: JobService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list)),
        );
      }),
    );

  const read: JobService["Service"]["read"] = Effect.fn("JobService.read")(
    function* ({ jobId }) {
      const job = yield* findJob(jobId);
      if (job === undefined) return yield* refuse("That job no longer exists.");
      const held = yield* isHeld;
      const tasks = yield* taskRows(
        sql`SELECT task_json AS "value" FROM job_tasks WHERE job_id = ${jobId} ORDER BY rowid`,
      );
      const done = yield* doneAmong(tasks);
      const details = new Map(
        (yield* sql<{ readonly id: string; readonly details: string }>`
          SELECT task_id AS "id", details FROM job_tasks WHERE job_id = ${jobId}
        `).map((row) => [row.id, row.details]),
      );
      const changed = yield* sql`
        SELECT change_json AS "value" FROM job_task_changes WHERE job_id = ${jobId} ORDER BY sequence
      `.pipe(Effect.flatMap(decodeChanges));
      return {
        job,
        tasks: yield* Effect.forEach(tasks, (task) =>
          Effect.map(checksSince(task.id, 0), (checks) => ({
            ...publicTask(task, waitOf(task, held, done)),
            details: details.get(task.id) ?? "",
            checks,
          })),
        ),
        changes: changed.map(({ value }) => value),
      };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read the job.")),
  );

  const settled: JobService["Service"]["settled"] = Effect.fn("JobService.settled")(
    function* ({ limit, before }) {
      const jobs = (yield* sql`
        SELECT job_json AS "value" FROM jobs
        WHERE settled_at IS NOT NULL ${before === undefined ? sql`` : sql`AND settled_at < ${before}`}
        ORDER BY settled_at DESC LIMIT ${limit ?? SETTLED_PAGE}
      `.pipe(Effect.flatMap(decodeJobs))).map(({ value }) => value);
      if (jobs.length === 0) return { jobs, tasks: [] };
      const ids = jobs.map(({ id }) => id);
      const tasks = yield* taskRows(sql`
        SELECT task_json AS "value" FROM job_tasks WHERE ${sql.in("job_id", ids)} ORDER BY rowid
      `);
      return { jobs, tasks: tasks.map((task) => publicTask(task, null)) };
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read the finished jobs.")),
  );

  yield* scheduler.register("jobs", look);

  return JobService.of({
    list,
    subscribe,
    read,
    settled,
    add,
    reorder,
    control,
    stopAll,
    startAgain,
    workspaceFor,
    refuseWatched,
    noteRound,
  });
});

export const layer = Layer.effect(JobService, make);
