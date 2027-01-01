import type { JobId, JobTask, JobTaskState } from "@t3tools/contracts/jobs";

export type JobColumn = "waiting" | "running" | "needs-you" | "stopped" | "finished";

const COLUMNS: Readonly<Record<JobTaskState, JobColumn>> = {
  planned: "waiting",
  waiting_for_approval: "needs-you",
  queued: "waiting",
  retrying: "waiting",
  allocated: "running",
  running: "running",
  checking: "needs-you",
  waiting_for_user: "needs-you",
  failed: "needs-you",
  paused: "stopped",
  done: "finished",
  cancelled: "finished",
};

/** Where a task stands on a board. */
export const jobColumn = ({ state }: Pick<JobTask, "state">): JobColumn => COLUMNS[state];

/** How far a job is: cancelled tasks no longer count. */
export function jobProgress(tasks: ReadonlyArray<Pick<JobTask, "jobId" | "state">>, jobId: JobId) {
  const counted = tasks.filter((task) => task.jobId === jobId && task.state !== "cancelled");
  return {
    done: counted.filter(({ state }) => state === "done").length,
    total: counted.length,
  };
}

/** Tasks that wait for the user, the ones that stop their job first. */
export const tasksNeedingUser = <Task extends Pick<JobTask, "state">>(
  tasks: ReadonlyArray<Task>,
): ReadonlyArray<Task> => tasks.filter((task) => jobColumn(task) === "needs-you");

export type JobTone = "needs-you" | "failed" | "running" | "checking" | "waiting" | "done";

export function taskTone({ state, needs }: Pick<JobTask, "state" | "needs">): JobTone {
  if (state === "failed" || (state === "waiting_for_user" && needs === "help")) return "failed";
  if (state === "checking") return "checking";
  if (state === "done") return "done";
  const column = jobColumn({ state });
  if (column === "needs-you") return "needs-you";
  return column === "running" ? "running" : "waiting";
}

const TONE_ORDER: ReadonlyArray<JobTone> = [
  "failed",
  "needs-you",
  "running",
  "checking",
  "waiting",
  "done",
];

/** The task that says most about its job now. */
export function leadingTask<Task extends Pick<JobTask, "state" | "needs">>(
  tasks: ReadonlyArray<Task>,
): Task | undefined {
  return tasks
    .filter((task) => task.state !== "cancelled")
    .sort(
      (left, right) => TONE_ORDER.indexOf(taskTone(left)) - TONE_ORDER.indexOf(taskTone(right)),
    )[0];
}

/** Whole minutes from `since` to `until`. */
export const minutesBetween = (since: string, until: number) =>
  Math.max(0, Math.floor((until - Date.parse(since)) / 60_000));

export type SettledOutcome = "done" | "failed" | "cancelled";

/** How a settled job ended. */
export function settledOutcome(tasks: ReadonlyArray<Pick<JobTask, "state">>): SettledOutcome {
  if (tasks.some(({ state }) => state === "failed")) return "failed";
  return tasks.some(({ state }) => state === "done") ? "done" : "cancelled";
}
