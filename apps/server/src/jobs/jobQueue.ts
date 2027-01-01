import type { JobTask, JobTaskId, JobTaskKind, JobTaskPriority } from "@t3tools/contracts/jobs";

const PRIORITY_RANK: Readonly<Record<JobTaskPriority, number>> = { high: 0, normal: 1, low: 2 };

/** How often others may pass a task that does not fit before the queue saves memory for it. */
export const MAX_OVERTAKEN = 3;

const GiB = 1024 ** 3;
/** Used until a task of the kind has run in the project. */
export const FIRST_WEIGHTS: Readonly<Record<JobTaskKind, number>> = {
  lookup: GiB,
  edit: 2 * GiB,
  review: 2 * GiB,
  test: 4 * GiB,
  build: 4 * GiB,
  other: 2 * GiB,
};

/** Follows a higher peak at once and a lower one slowly: too little memory hurts more than a wait. */
export const learnWeight = (current: number | null, peak: number) =>
  current === null ? peak : Math.max(peak, Math.round(current * 0.7 + peak * 0.3));

export type LineTask = Pick<
  JobTask,
  "id" | "state" | "priority" | "weightBytes" | "dependsOn" | "stateSince"
> & { readonly position: number; readonly overtaken: number };

export const isInLine = (task: Pick<JobTask, "state">) =>
  task.state === "queued" || task.state === "retrying";

/** Has an agent, or is getting one. */
export const holdsMemory = (task: Pick<JobTask, "state">) =>
  task.state === "allocated" || task.state === "running" || task.state === "waiting_for_user";

const compareLine = (left: LineTask, right: LineTask) =>
  PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority] || left.position - right.position;

/** Waiting tasks in the order they may start: priority first, then the oldest. */
export const lineOf = <T extends LineTask>(tasks: ReadonlyArray<T>) =>
  tasks.filter(isInLine).toSorted(compareLine);

/** What a task still waits for. A failed or cancelled task keeps the ones after it waiting. */
export const openDependencies = (
  task: Pick<LineTask, "dependsOn">,
  done: ReadonlySet<JobTaskId>,
): ReadonlyArray<JobTaskId> => task.dependsOn.filter((id) => !done.has(id));

/**
 * The next task to start from `ready`, which is in line order. A lighter task may pass one that
 * does not fit, but only `MAX_OVERTAKEN` times; then nothing passes it until running tasks have
 * freed enough. With nothing running there is nothing to wait for, so the lighter one goes.
 */
export function chooseNext<T extends LineTask>(input: {
  readonly ready: ReadonlyArray<T>;
  readonly fits: (task: T) => boolean;
  readonly othersRunning: boolean;
}): { readonly start: T | null; readonly passed: ReadonlyArray<T> } {
  const passed: Array<T> = [];
  for (const task of input.ready) {
    if (input.fits(task)) return { start: task, passed };
    if (input.othersRunning && task.overtaken >= MAX_OVERTAKEN) break;
    passed.push(task);
  }
  return { start: null, passed: [] };
}

/** The running task to pause when memory is critical: lowest priority, then last started. */
export function leastImportant<T extends Pick<JobTask, "state" | "priority" | "startedAt">>(
  tasks: ReadonlyArray<T>,
): T | null {
  const running = tasks.filter(({ state }) => state === "running");
  // The last one goes on, or nothing would ever finish and free its memory.
  if (running.length < 2) return null;
  return (
    running.toSorted(
      (left, right) =>
        PRIORITY_RANK[right.priority] - PRIORITY_RANK[left.priority] ||
        (right.startedAt ?? "").localeCompare(left.startedAt ?? ""),
    )[0] ?? null
  );
}
