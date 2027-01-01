import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isLeadThreadId } from "@t3tools/contracts/lead";
import type { Job, JobTask } from "@t3tools/contracts/jobs";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useQuietThreadShells } from "../../state/entities";
import { useJobs } from "./useJobs";

export interface TaskThread {
  readonly job: Job;
  readonly task: JobTask;
  /** `lead` is the task's own agent; `sub` is an agent that one started. */
  readonly role: "lead" | "sub";
}

/** The task a thread belongs to, from the threads above it. */
export function findTaskThread(
  threadId: ThreadId,
  jobs: ReadonlyArray<Job>,
  tasks: ReadonlyArray<JobTask>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): TaskThread | null {
  const seen = new Set<ThreadId>();
  let current: ThreadId | null = threadId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const task = tasks.find((entry) => entry.threadId === current);
    const job = jobs.find(({ id }) => id === task?.jobId);
    if (task && job) return { job, task, role: current === threadId ? "lead" : "sub" };
    const lineage: EnvironmentThreadShell["lineage"] | undefined = shells.find(
      ({ id }) => id === current,
    )?.lineage;
    current =
      lineage?.relationshipToParent === "subagent" && lineage.sideChat !== true
        ? lineage.parentThreadId
        : null;
  }
  return null;
}

/** Whether a thread is the Chief's, whose view is the Chief page. */
export function useIsChiefThread(ref: ScopedThreadRef | null): boolean {
  const { environmentId } = useJobs();
  return ref !== null && ref.environmentId === environmentId && isLeadThreadId(ref.threadId);
}

export function useTaskThread(ref: ScopedThreadRef | null): TaskThread | null {
  const { environmentId, snapshot } = useJobs();
  const shells = useQuietThreadShells();
  if (ref === null || snapshot === null || ref.environmentId !== environmentId) return null;
  if (isLeadThreadId(ref.threadId)) return null;
  return findTaskThread(
    ref.threadId,
    snapshot.jobs,
    snapshot.tasks,
    shells.filter((shell) => shell.environmentId === environmentId),
  );
}

/** The agents a thread started, newest last. */
export function subAgentShells(
  threadId: ThreadId,
  environmentId: string,
  shells: ReadonlyArray<EnvironmentThreadShell>,
) {
  return shells.filter(
    (shell) =>
      shell.environmentId === environmentId &&
      shell.lineage.parentThreadId === threadId &&
      shell.lineage.relationshipToParent === "subagent" &&
      shell.lineage.sideChat !== true,
  );
}
