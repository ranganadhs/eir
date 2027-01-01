import { type JobTone } from "@t3tools/client-runtime/jobs";
import { gigabytes } from "@t3tools/client-runtime/memory";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  jobTaskCan,
  type Job,
  type JobTask,
  type JobTaskAction,
  type JobTaskId,
  type JobsControlInput,
} from "@t3tools/contracts/jobs";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { NeedsCard } from "./NeedsCard";
import { TaskQuestionCard } from "./TaskQuestionCard";

const TONE_DOT: Record<JobTone, string> = {
  "needs-you": "bg-warning",
  failed: "bg-destructive",
  running: "bg-success",
  checking: "bg-info",
  waiting: "bg-muted-foreground",
  done: "bg-success/64",
};

export const TONE_TEXT: Record<JobTone, string> = {
  "needs-you": "text-warning",
  failed: "text-destructive",
  running: "text-success",
  checking: "text-info",
  waiting: "text-muted-foreground",
  done: "text-muted-foreground",
};

export function ToneDot({ tone }: { readonly tone: JobTone }) {
  return <span className={cn("block size-2 shrink-0 rounded-full", TONE_DOT[tone])} />;
}

export function formatGigabytes(bytes: number) {
  return `${gigabytes(bytes)} GB`;
}

export function formatClock(at: string) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatMinutes(minutes: number) {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** One short line saying where a task stands. */
export function useTaskStatus(tasks: ReadonlyArray<JobTask>) {
  const gt = useGT();
  return (task: JobTask): string => {
    switch (task.state) {
      case "planned":
        return gt`Planned`;
      case "waiting_for_approval":
        return gt`Waiting for your yes`;
      case "queued":
      case "retrying": {
        const wait = task.wait;
        if (wait?.type === "memory") return wait.reason ?? gt`Waits for memory`;
        if (wait?.type === "held") return gt`Stopped by you`;
        if (wait?.type === "dependencies") {
          const first = tasks.find(({ id }) => id === wait.taskIds[0]);
          return first ? gt`After ${{ task: first.title }}` : gt`Waits for another task`;
        }
        return gt`Waits its turn`;
      }
      case "allocated":
        return gt`Starting`;
      case "running":
        return task.pausing === null ? gt`Running` : gt`Pausing after this step`;
      case "checking":
        return gt`Waiting for your check`;
      case "waiting_for_user":
        return task.needs === "help" ? gt`Stuck` : gt`Has a question`;
      case "paused":
        return gt`Paused`;
      case "done":
        return gt`Done`;
      case "failed":
        return gt`Failed`;
      case "cancelled":
        return gt`Cancelled`;
    }
  };
}

export function useToastFailure() {
  const m = useMessages();
  return (title: string, result: Parameters<typeof squashAtomCommandFailure>[0]) =>
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
    });
}

/** Applies an action to the tasks it fits, and says when it fails. */
export function useControlTasks(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const toastFailure = useToastFailure();
  const control = useAtomCommand(serverEnvironment.controlJobTasks, { reportFailure: false });
  return async (
    tasks: ReadonlyArray<JobTask>,
    action: JobTaskAction,
    reason?: string,
    agent?: Pick<JobsControlInput, "threadId" | "modelSelection">,
  ) => {
    const taskIds: Array<JobTaskId> = tasks
      .filter((task) => jobTaskCan(task, action))
      .map(({ id }) => id);
    if (environmentId === null || taskIds.length === 0) return false;
    const result = await control({
      environmentId,
      input: { taskIds, action, ...(reason ? { reason } : {}), ...agent },
    });
    if (result._tag === "Failure") toastFailure(gt`That did not work`, result);
    return result._tag === "Success";
  };
}

export function useOpenThread(environmentId: EnvironmentId | null) {
  const navigate = useNavigate();
  return (threadId: ThreadId) => {
    if (environmentId === null) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };
}

export function useOpenJob() {
  const navigate = useNavigate();
  return (jobId: string) => void navigate({ to: "/jobs", search: { job: jobId } });
}

/** What one waiting task asks of the user, with the buttons that answer it. */
export function TaskNeedsCard(props: {
  readonly environmentId: EnvironmentId;
  readonly job: Job | undefined;
  readonly task: JobTask;
  /** Shown on the task's own page, which needs no way there. */
  readonly inTask?: boolean;
}) {
  const gt = useGT();
  const control = useControlTasks(props.environmentId);
  const openThread = useOpenThread(props.environmentId);
  const openJob = useOpenJob();
  const { task } = props;
  const name = { task: task.title };
  const open = props.inTask ? null : (
    <Button size="sm" variant="secondary" onClick={() => openJob(task.jobId)}>
      {gt`Open job`}
    </Button>
  );
  const body = (
    <>
      {props.job ? `${props.job.title}. ` : null}
      {task.lastCheck?.finding ?? task.reason}
    </>
  );
  const act = (action: JobTaskAction, label: string, primary = false) => (
    <Button
      size="sm"
      variant={primary ? "warning" : "secondary"}
      onClick={() => void control([task], action)}
    >
      {label}
    </Button>
  );
  if (task.state === "waiting_for_approval" && task.suggestion !== undefined) {
    return (
      <NeedsCard
        eyebrow={gt`Suggestion · ${{ source: task.suggestion }}`}
        title={task.title}
        body={null}
      >
        {act("approve", gt`Do it`, true)}
        {act("cancel", gt`Dismiss`)}
      </NeedsCard>
    );
  }
  if (task.state === "waiting_for_approval") {
    return (
      <NeedsCard title={gt`Start ${name}?`} body={body}>
        {act("approve", gt`Start`, true)}
        {act("cancel", gt`Not now`)}
        {open}
      </NeedsCard>
    );
  }
  if (task.state === "checking") {
    return (
      <NeedsCard title={gt`Is ${name} right?`} body={body}>
        {act("pass", gt`Looks good`, true)}
        {act("reject", gt`Try again`)}
        {open}
      </NeedsCard>
    );
  }
  if (task.state === "failed") {
    return (
      <NeedsCard title={gt`${name} failed`} body={body}>
        {act("retry", gt`Retry`, true)}
        {act("cancel", gt`Cancel task`)}
        {open}
      </NeedsCard>
    );
  }
  if (task.needs !== "help" && task.threadId) {
    return (
      <TaskQuestionCard
        environmentId={props.environmentId}
        task={task}
        context={props.job ? `${props.job.title}. ${task.reason}` : task.reason}
        open={
          props.inTask ? null : (
            <Button size="sm" variant="ghost" onClick={() => openThread(task.threadId!)}>
              {gt`Open task`}
            </Button>
          )
        }
      />
    );
  }
  return (
    <NeedsCard
      title={task.needs === "help" ? gt`${name} is stuck` : gt`${name} has a question`}
      body={body}
    >
      {task.threadId ? (
        <Button size="sm" variant="warning" onClick={() => openThread(task.threadId!)}>
          {gt`Look at it`}
        </Button>
      ) : null}
      {task.needs === "help" ? act("resume", gt`Keep going`) : null}
      {open}
    </NeedsCard>
  );
}
