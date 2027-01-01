import { minutesBetween, taskTone } from "@t3tools/client-runtime/jobs";
import { shortFolder } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  jobTaskCan,
  type Job,
  type JobDetail,
  type JobTask,
  type JobTaskAction,
} from "@t3tools/contracts/jobs";
import { useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  CircleXIcon,
  HourglassIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Radio, RadioGroup } from "../ui/radio-group";
import {
  formatClock,
  formatGigabytes,
  formatMinutes,
  TaskNeedsCard,
  TONE_TEXT,
  useControlTasks,
  useOpenThread,
  useTaskStatus,
} from "./jobsUi";

function TaskIcon({ task }: { readonly task: JobTask }) {
  const tone = taskTone(task);
  const Icon =
    task.state === "done"
      ? CircleCheckIcon
      : tone === "failed"
        ? CircleXIcon
        : tone === "needs-you"
          ? ShieldCheckIcon
          : tone === "running"
            ? CircleDashedIcon
            : task.state === "paused"
              ? CirclePauseIcon
              : HourglassIcon;
  return (
    <Icon
      className={cn("size-4.5 shrink-0", task.state === "done" ? "text-success" : TONE_TEXT[tone])}
    />
  );
}

/** A task that cannot go on by itself, with the ways to carry on. */
function StuckCard(props: {
  readonly environmentId: EnvironmentId;
  readonly task: JobDetail["tasks"][number];
}) {
  const gt = useGT();
  const control = useControlTasks(props.environmentId);
  const openThread = useOpenThread(props.environmentId);
  const { task } = props;
  const options: ReadonlyArray<{ action: JobTaskAction; title: string; note: string }> = [
    ...(jobTaskCan(task, "resume")
      ? [
          {
            action: "resume" as const,
            title: gt`Keep going from where it was`,
            note: gt`The same agent continues with the work so far`,
          },
        ]
      : []),
    ...(jobTaskCan(task, "retry")
      ? [
          {
            action: "retry" as const,
            title: gt`Try again`,
            note: gt`A new agent starts and is told that earlier work may exist`,
          },
        ]
      : []),
    {
      action: "cancel" as const,
      title: gt`Cancel this task`,
      note: gt`Finished work stays`,
    },
  ];
  const [choice, setChoice] = useState(options[0]!.action);
  return (
    <section className="rounded-xl border border-warning bg-card p-4">
      <h3 className="text-base font-semibold">{gt`${{ task: task.title }} cannot go on`}</h3>
      <p className="mt-2 text-sm text-muted-foreground">{task.lastCheck?.finding ?? task.reason}</p>
      <RadioGroup
        className="mt-3"
        value={choice}
        onValueChange={(next) => setChoice(next as JobTaskAction)}
      >
        {options.map((option, index) => (
          <label
            key={option.action}
            className={cn(
              "flex items-center gap-3 rounded-lg border bg-muted p-3 text-sm",
              choice === option.action ? "border-warning" : "border-transparent",
            )}
          >
            <Radio value={option.action} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{option.title}</span>
              <span className="block text-muted-foreground">{option.note}</span>
            </span>
            {index === 0 ? (
              <span className="text-xs font-medium text-warning">{gt`Suggested`}</span>
            ) : null}
          </label>
        ))}
      </RadioGroup>
      <div className="mt-3 flex gap-2">
        <Button size="sm" variant="warning" onClick={() => void control([task], choice)}>
          {gt`Continue`}
        </Button>
        {task.threadId ? (
          <Button size="sm" variant="secondary" onClick={() => openThread(task.threadId!)}>
            {gt`Say something else`}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function TaskRow(props: {
  readonly environmentId: EnvironmentId;
  readonly task: JobDetail["tasks"][number];
  readonly tasks: ReadonlyArray<JobTask>;
  readonly now: number;
}) {
  const gt = useGT();
  const openThread = useOpenThread(props.environmentId);
  const status = useTaskStatus(props.tasks);
  const control = useControlTasks(props.environmentId);
  const { task } = props;
  // A task that waits for a yes opens with what it is about to do.
  const [open, setOpen] = useState(task.state === "waiting_for_approval");
  const took =
    task.startedAt && task.finishedAt
      ? formatMinutes(minutesBetween(task.startedAt, Date.parse(task.finishedAt)))
      : null;
  const running =
    task.state === "running" && task.startedAt
      ? formatMinutes(minutesBetween(task.startedAt, props.now))
      : null;
  const action = (value: JobTaskAction, label: string, primary = false) =>
    jobTaskCan(task, value) ? (
      <Button
        size="xs"
        variant={primary ? "warning" : "secondary"}
        onClick={() => void control([task], value)}
      >
        {label}
      </Button>
    ) : null;
  return (
    <li className="border-b py-3">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-start text-sm"
        onClick={() => setOpen(!open)}
      >
        <TaskIcon task={task} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{task.title}</span>
          <span className="block truncate text-muted-foreground">
            {task.state === "done" || task.state === "cancelled" ? task.reason : status(task)}
          </span>
        </span>
        <span className="text-muted-foreground tabular-nums">
          {formatGigabytes(task.weightBytes)}
        </span>
        <span className={cn("w-40 shrink-0 text-end", TONE_TEXT[taskTone(task)])}>
          {took ? gt`Done in ${{ took }}` : (running ?? status(task))}
        </span>
      </button>
      {open ? (
        <div className="mt-2 ps-7.5">
          <ChatMarkdown text={task.details} cwd={undefined} className="text-sm" />
          <div className="mt-3 flex flex-wrap gap-2">
            {action("approve", gt`Approve`, true)}
            {action("pass", gt`Looks good`, true)}
            {action("reject", gt`Try again`)}
            {action("pause", gt`Pause`)}
            {action("resume", gt`Resume`)}
            {action("retry", gt`Retry`)}
            {action("cancel", gt`Cancel task`)}
            {task.threadId ? (
              <Button size="xs" variant="ghost" onClick={() => openThread(task.threadId!)}>
                {gt`Open the task`}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function JobDetailView(props: {
  readonly environmentId: EnvironmentId;
  readonly job: Job;
  readonly detail: JobDetail;
  readonly tasks: ReadonlyArray<JobTask>;
}) {
  const gt = useGT();
  const openThread = useOpenThread(props.environmentId);
  const control = useControlTasks(props.environmentId);
  const now = Date.parse(`${useNowMinute()}Z`);
  const { job, detail } = props;
  const tasks = detail.tasks;
  const folder = tasks.find(({ workspacePath }) => workspacePath !== null)?.workspacePath;
  const stuck = tasks.filter(
    (task) =>
      task.state === "failed" || (task.state === "waiting_for_user" && task.needs === "help"),
  );
  const watched =
    tasks.find(({ state }) => state === "running") ??
    tasks.findLast(({ threadId }) => threadId !== null);
  const checks = tasks
    .flatMap((task) => task.checks.map((check) => ({ task, check })))
    .sort((left, right) => left.check.at.localeCompare(right.check.at));
  const can = (action: JobTaskAction) => tasks.some((task) => jobTaskCan(task, action));
  const all = (action: JobTaskAction, label: string) =>
    can(action) ? (
      <Button size="sm" variant="secondary" onClick={() => void control(tasks, action)}>
        {label}
      </Button>
    ) : null;
  return (
    <div className="flex flex-col gap-4 px-6 py-6">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <Link to="/lead" className="text-xs text-muted-foreground hover:text-foreground">
            {gt`Chief`} ›
          </Link>
          <h2 className="text-xl font-semibold">{job.title}</h2>
          {tasks.every(({ threadId }) => threadId === null) ? (
            <p className="text-sm text-muted-foreground">{gt`No agent yet.`}</p>
          ) : null}
          {stuck.length > 0 ? (
            <p className="text-sm text-destructive">
              {gt`Stuck at ${{ time: formatClock(stuck[0]!.stateSince) }}`}
            </p>
          ) : folder ? (
            <p className="truncate font-mono text-xs text-muted-foreground">
              {shortFolder(folder)}
            </p>
          ) : null}
        </div>
        {all("pause", gt`Pause`)}
        {all("resume", gt`Resume`)}
        {all("cancel", gt`Cancel job`)}
      </header>
      {job.summary ? <p className="max-w-2xl text-sm">{job.summary}</p> : null}
      {stuck.map((task) => (
        <StuckCard key={task.id} environmentId={props.environmentId} task={task} />
      ))}
      {tasks
        .filter((task) => task.state === "waiting_for_user" && task.needs !== "help")
        .map((task) => (
          <TaskNeedsCard
            key={task.id}
            environmentId={props.environmentId}
            job={undefined}
            task={task}
          />
        ))}
      <ul className="border-t">
        {tasks.map((task) => (
          <TaskRow
            key={task.id}
            environmentId={props.environmentId}
            task={task}
            tasks={props.tasks}
            now={now}
          />
        ))}
      </ul>
      {checks.length > 0 ? (
        <section>
          <h3 className="mb-1 text-sm font-semibold">{gt`What Eir checked`}</h3>
          <ul>
            {checks.map(({ task, check }) => (
              <li
                key={`${task.id}:${check.at}`}
                className="flex gap-3 border-b py-2.5 text-sm text-muted-foreground"
              >
                <span className="min-w-0 flex-1">
                  {task.title}: {check.finding}
                </span>
                <span className="tabular-nums">{formatClock(check.at)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <div className="mb-1 flex items-center justify-between">
          <h3 className="text-sm font-semibold">{gt`Latest activity`}</h3>
          {watched?.threadId ? (
            <Button size="xs" variant="ghost" onClick={() => openThread(watched.threadId!)}>
              {gt`Open the task`}
            </Button>
          ) : null}
        </div>
        <ul className="flex flex-col gap-1.5 text-sm">
          {detail.changes
            .toReversed()
            .slice(0, 6)
            .map((change) => (
              <li key={`${change.taskId}:${change.at}:${change.to}`} className="flex gap-3">
                <span className="text-muted-foreground tabular-nums">{formatClock(change.at)}</span>
                <span className="min-w-0 flex-1">
                  {tasks.find(({ id }) => id === change.taskId)?.title}: {change.reason}
                </span>
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}
