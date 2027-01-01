import { leadingTask, tasksNeedingUser } from "@t3tools/client-runtime/jobs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { Job, JobTask } from "@t3tools/contracts/jobs";
import { isLeadThreadId, isTaskLeadThreadId } from "@t3tools/contracts/lead";

/** One task lead as the Chief's list shows it: its job, and the task that says where it stands. */
export interface LeadRow {
  readonly job: Job;
  readonly task: JobTask;
}

const DIRECT_CHATS = 6;

/** A job's row goes to the first group it fits, so each job is listed once. */
export function groupTaskLeads(
  open: { readonly jobs: ReadonlyArray<Job>; readonly tasks: ReadonlyArray<JobTask> },
  settled: { readonly jobs: ReadonlyArray<Job>; readonly tasks: ReadonlyArray<JobTask> } | null,
  today: string,
) {
  const needsYou: Array<LeadRow> = [];
  const working: Array<LeadRow> = [];
  const doneToday: Array<LeadRow> = [];
  const isToday = (at: string | null) => at !== null && new Date(at).toDateString() === today;
  for (const job of open.jobs) {
    const tasks = open.tasks.filter((task) => task.jobId === job.id);
    const waiting = tasksNeedingUser(tasks)[0];
    if (waiting) {
      needsYou.push({ job, task: waiting });
      continue;
    }
    const task = leadingTask(tasks);
    if (!task || task.state === "cancelled") continue;
    if (task.state !== "done") working.push({ job, task });
    else if (isToday(task.finishedAt)) doneToday.push({ job, task });
  }
  for (const job of settled?.jobs ?? []) {
    if (!isToday(job.settledAt)) continue;
    const task = leadingTask(settled?.tasks.filter((entry) => entry.jobId === job.id) ?? []);
    if (task?.state === "done") doneToday.push({ job, task });
  }
  return { needsYou, working, doneToday };
}

/** The user's own recent chats: not the Chief, not a task's agent, not an agent's agent. */
export function directChats(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  tasks: ReadonlyArray<JobTask>,
): ReadonlyArray<EnvironmentThreadShell> {
  const taskThreads = new Set(tasks.map((task) => task.threadId));
  return shells
    .filter(
      (shell) =>
        !isLeadThreadId(shell.id) &&
        !isTaskLeadThreadId(shell.id) &&
        !taskThreads.has(shell.id) &&
        shell.lineage.relationshipToParent !== "subagent" &&
        shell.lineage.sideChat !== true &&
        shell.archivedAt === null &&
        shell.latestUserMessageAt !== null,
    )
    .toSorted((left, right) => right.latestUserMessageAt!.localeCompare(left.latestUserMessageAt!))
    .slice(0, DIRECT_CHATS);
}
