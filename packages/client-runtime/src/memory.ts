import type { MemoryProcess, MemorySnapshot, MemoryStatus } from "@t3tools/contracts/memory";

const GiB = 1024 ** 3;

/** "3.1", for "GB" text. */
export function gigabytes(bytes: number) {
  return (bytes / GiB).toFixed(1);
}

export function totalBytes(processes: ReadonlyArray<{ readonly bytes: number }>) {
  return processes.reduce((sum, process) => sum + process.bytes, 0);
}

export const memoryProcessKey = (process: Pick<MemoryProcess, "pid" | "startedAt">) =>
  `${process.pid}:${process.startedAt}`;

/** Stale processes are chosen unless the user unticks them; dev servers only when ticked. */
export function chosenProcesses(
  snapshot: Pick<MemorySnapshot, "stale" | "devServers">,
  unticked: ReadonlySet<string>,
  ticked: ReadonlySet<string>,
): ReadonlyArray<MemoryProcess> {
  return [
    ...snapshot.stale.filter((process) => !unticked.has(memoryProcessKey(process))),
    ...snapshot.devServers.filter((process) => ticked.has(memoryProcessKey(process))),
  ];
}

/** The largest whole unit of an idle time. */
export function idleDuration(seconds: number) {
  if (seconds >= 2 * 86_400) return { unit: "days", value: Math.floor(seconds / 86_400) } as const;
  if (seconds >= 2 * 3_600) return { unit: "hours", value: Math.floor(seconds / 3_600) } as const;
  return { unit: "minutes", value: Math.floor(seconds / 60) } as const;
}

/** `~` for a home folder, however the machine spells it. */
export function shortFolder(folder: string) {
  return folder.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

/** The episode to announce, given the last one announced for this environment. */
export function episodeToAnnounce(status: MemoryStatus, announced: number | null) {
  return status.episode !== null && status.episode !== announced ? status.episode : null;
}

export interface TimelineTask {
  readonly id: string;
  readonly title: string;
  readonly bytes: number;
  readonly kind: "done" | "running" | "checking" | "waiting";
  /** Milliseconds. Ignored for a waiting task, which has no known start. */
  readonly start: number;
  /** Null while it still runs or waits. */
  readonly end: number | null;
}

export interface TimelineBlock extends TimelineTask {
  readonly left: number;
  readonly right: number;
  /** How much memory the blocks under it take. */
  readonly base: number;
}

/**
 * Places each task over its time, on top of whatever overlaps it. A running task keeps its place
 * up to `now`, and a waiting one stands after `now`: nobody knows when it starts.
 */
export function memoryTimeline(
  tasks: ReadonlyArray<TimelineTask>,
  window: { readonly from: number; readonly now: number; readonly to: number },
): ReadonlyArray<TimelineBlock> {
  const { from, now, to } = window;
  const span = (task: TimelineTask) =>
    task.kind === "waiting"
      ? { left: now, right: to }
      : {
          left: Math.max(from, task.start),
          right: task.end ?? Math.min(to, now + (to - now) / 2),
        };
  const placed: Array<TimelineBlock> = [];
  // Hermes has no toSorted.
  const order = [...tasks].sort(
    (a, b) => Number(a.kind === "waiting") - Number(b.kind === "waiting") || a.start - b.start,
  );
  for (const task of order) {
    const { left, right } = span(task);
    if (right <= left) continue;
    let base = 0;
    const under = placed
      .filter((block) => block.left < right && left < block.right)
      .sort((a, b) => a.base - b.base);
    for (const block of under) {
      if (block.base < base + task.bytes && base < block.base + block.bytes) {
        base = block.base + block.bytes;
      }
    }
    placed.push({ ...task, left, right, base });
  }
  return placed;
}
