import { leadingTask, tasksNeedingUser } from "@t3tools/client-runtime/jobs";
import type { Job, JobTask } from "@t3tools/contracts/jobs";

import { useQuietThreadShells } from "../../state/entities";
import { useJobs, useSettledJobs } from "../jobs/useJobs";

const SETTLED_PREVIEW = 3;

export interface CurrentJobRow {
  readonly job: Job;
  readonly lead: JobTask | undefined;
}

/** Threads outside the job queue that run or wait for the user. */
export function useThreadsOutsideJobs(tasks: ReadonlyArray<JobTask>) {
  const threads = useQuietThreadShells();
  const inJobs = new Set(tasks.flatMap((task) => (task.threadId ? [task.threadId] : [])));
  const outside = threads.filter((thread) => !inJobs.has(thread.id));
  return {
    running: outside.filter((thread) => thread.runtime?.status === "running"),
    needingUser: outside.filter(
      (thread) => thread.hasPendingApprovals || thread.hasPendingUserInput,
    ),
  };
}

export function useSidebarData() {
  const { environmentId, snapshot } = useJobs();
  const tasks = snapshot?.tasks ?? [];
  const currentJobs: ReadonlyArray<CurrentJobRow> = (snapshot?.jobs ?? []).map((job) => ({
    job,
    lead: leadingTask(tasks.filter((task) => task.jobId === job.id)),
  }));
  const settledCount = snapshot?.settledCount ?? 0;
  const settled = useSettledJobs(SETTLED_PREVIEW);
  const recentSettled = settledCount === 0 ? [] : (settled?.jobs ?? []);
  const needYou = tasksNeedingUser(tasks).length + useThreadsOutsideJobs(tasks).needingUser.length;
  return {
    environmentId,
    held: snapshot?.held ?? false,
    currentJobs,
    settledCount,
    recentSettled,
    needYou,
  };
}
