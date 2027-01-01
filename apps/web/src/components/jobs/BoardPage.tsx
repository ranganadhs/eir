import { jobColumn, minutesBetween, tasksNeedingUser } from "@t3tools/client-runtime/jobs";
import { memoryProcessKey, totalBytes } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Job, JobsSnapshot, JobTask } from "@t3tools/contracts/jobs";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PageShell } from "../shell/PageShell";
import { Button } from "../ui/button";
import { Composer } from "./Composer";
import {
  formatClock,
  formatGigabytes,
  formatMinutes,
  TaskNeedsCard,
  ToneDot,
  useOpenJob,
  useTaskStatus,
  useToastFailure,
} from "./jobsUi";
import { NeedsCard } from "./NeedsCard";
import { useJobs, useSettledJobs } from "./useJobs";
import { useTellLead } from "./useLead";

const GiB = 1024 ** 3;
const GRID = "grid grid-cols-[minmax(150px,0.7fr)_repeat(4,minmax(170px,1fr))] gap-x-3";

function StaleCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const toastFailure = useToastFailure();
  const { data } = useEnvironmentQuery(serverEnvironment.memoryLive({ environmentId, input: {} }));
  const close = useAtomCommand(serverEnvironment.closeProcesses, { reportFailure: false });
  const stale = data?.stale ?? [];
  if (stale.length === 0) return null;
  const closeAll = async () => {
    const result = await close({
      environmentId,
      input: { targets: stale.map(({ pid, startedAt }) => ({ pid, startedAt })), force: false },
    });
    if (result._tag === "Failure") toastFailure(gt`Could not close them`, result);
  };
  return (
    <NeedsCard
      title={gt`Close old processes (${{ count: stale.length }})?`}
      body={gt`They hold ${{ size: formatGigabytes(totalBytes(stale)) }}: ${{
        names: stale.map((process) => process.name).join(", "),
      }}`}
    >
      <Button key={memoryProcessKey(stale[0]!)} size="sm" variant="warning" onClick={closeAll}>
        {gt`Close all ${{ count: stale.length }}`}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => void navigate({ to: "/memory" })}>
        {gt`Choose`}
      </Button>
    </NeedsCard>
  );
}

function TaskCard(props: {
  readonly task: JobTask;
  readonly tasks: ReadonlyArray<JobTask>;
  readonly now: number;
}) {
  const openJob = useOpenJob();
  const status = useTaskStatus(props.tasks);
  const { task } = props;
  const column = jobColumn(task);
  const running = column === "running" && task.startedAt !== null;
  return (
    <button
      type="button"
      onClick={() => openJob(task.jobId)}
      className={cn(
        "w-full rounded-lg border border-transparent p-3 text-start",
        column === "running"
          ? "bg-success/12"
          : task.state === "checking"
            ? "bg-info/16"
            : column === "needs-you"
              ? "border-warning bg-card"
              : "bg-card",
      )}
    >
      <span className="flex items-start gap-2 text-sm font-medium">
        <span className="min-w-0 flex-1">{task.title}</span>
        <span className="text-xs tabular-nums">{formatGigabytes(task.weightBytes)}</span>
      </span>
      <span
        className={cn(
          "mt-1 block text-xs",
          column === "running"
            ? "text-success"
            : task.state === "checking"
              ? "text-info"
              : column === "needs-you"
                ? "text-warning"
                : "text-muted-foreground",
        )}
      >
        {status(task)}
        {running ? `, ${formatMinutes(minutesBetween(task.startedAt!, props.now))}` : ""}
      </span>
    </button>
  );
}

function JobRow(props: {
  readonly job: Job;
  readonly tasks: ReadonlyArray<JobTask>;
  readonly now: number;
}) {
  const openJob = useOpenJob();
  const tasks = props.tasks.filter(
    (task) => task.jobId === props.job.id && task.state !== "cancelled",
  );
  const lane = (matches: (task: JobTask) => boolean) => (
    <div className="flex flex-col gap-2">
      {tasks.filter(matches).map((task) => (
        <TaskCard key={task.id} task={task} tasks={props.tasks} now={props.now} />
      ))}
    </div>
  );
  return (
    <div className={cn(GRID, "border-b py-4")}>
      <button type="button" className="self-start text-start" onClick={() => openJob(props.job.id)}>
        <span className="block text-sm font-semibold">{props.job.title}</span>
        <span className="line-clamp-2 text-xs text-muted-foreground">{props.job.summary}</span>
      </button>
      {lane((task) => {
        const column = jobColumn(task);
        // A task that needs the user waits in line until they answer.
        return (
          column === "waiting" ||
          column === "stopped" ||
          (column === "needs-you" && task.state !== "checking")
        );
      })}
      {lane((task) => jobColumn(task) === "running")}
      {lane((task) => task.state === "checking")}
      <ul className="flex flex-col gap-2 pt-2">
        {tasks
          .filter((task) => task.state === "done")
          .map((task) => (
            <li key={task.id} className="flex items-start gap-2 text-sm text-muted-foreground">
              <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" />
              {task.title}
            </li>
          ))}
      </ul>
    </div>
  );
}

function MemoryUse({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const keepFreeGb = useEnvironmentSettings(environmentId, (settings) => settings.memoryKeepFreeGb);
  const { data } = useEnvironmentQuery(serverEnvironment.memoryLive({ environmentId, input: {} }));
  if (data === null) return null;
  const used = data.groups
    .filter(({ kind }) => kind === "eir" || kind === "agents")
    .reduce((sum, group) => sum + group.bytes, data.reservedBytes);
  const room = used + Math.max(0, data.freeBytes - data.reservedBytes - keepFreeGb * GiB);
  return (
    <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground max-md:hidden">
      {gt`Tasks use ${{ used: formatGigabytes(used) }} of ${{ room: formatGigabytes(room) }}`}
      <div className="h-2 w-36 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full bg-success"
          style={{ width: `${room === 0 ? 0 : (used / room) * 100}%` }}
        />
      </div>
    </div>
  );
}

function BoardContent({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: JobsSnapshot;
}) {
  const gt = useGT();
  const { tell } = useTellLead(environmentId);
  const now = Date.parse(`${useNowMinute()}Z`);
  const settled = useSettledJobs(20);
  const { jobs, tasks } = snapshot;
  const needing = tasksNeedingUser(tasks);
  const today = new Date(now).toDateString();
  const finished = (settled?.jobs ?? []).filter(
    (job) => job.settledAt && new Date(job.settledAt).toDateString() === today,
  );
  const columns = [
    { key: "waiting", title: gt`In line`, tone: "waiting" as const },
    { key: "running", title: gt`Running`, tone: "running" as const },
    { key: "checking", title: gt`Checking`, tone: "checking" as const },
    { key: "done", title: gt`Done`, tone: "done" as const },
  ];
  const countOf = (key: string) =>
    tasks.filter((task) =>
      key === "checking"
        ? task.state === "checking"
        : key === "done"
          ? task.state === "done"
          : key === "running"
            ? jobColumn(task) === "running"
            : task.state !== "checking" &&
              ["waiting", "stopped", "needs-you"].includes(jobColumn(task)),
    ).length;
  return (
    <>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
        {needing.length > 0 ? (
          <h2 className="mb-3 text-lg font-semibold">
            {gt`Waiting for you: ${{ count: needing.length }}`}
          </h2>
        ) : null}
        <div className="mb-5 grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3 empty:hidden">
          <StaleCard environmentId={environmentId} />
          {needing.map((task) => (
            <TaskNeedsCard
              key={task.id}
              environmentId={environmentId}
              job={jobs.find(({ id }) => id === task.jobId)}
              task={task}
            />
          ))}
        </div>
        <div className="min-w-[860px]">
          <div className={cn(GRID, "border-b pb-2 text-sm font-medium")}>
            <span className="text-muted-foreground">{gt`Job`}</span>
            {columns.map((column) => (
              <span key={column.key} className="flex items-center gap-2">
                <ToneDot tone={column.tone} />
                {column.title}
                <span className="font-normal text-muted-foreground">{countOf(column.key)}</span>
              </span>
            ))}
          </div>
          {jobs.map((job) => (
            <JobRow key={job.id} job={job} tasks={tasks} now={now} />
          ))}
          {jobs.length === 0 ? (
            <p className="border-b py-12 text-center text-sm text-muted-foreground">
              {gt`No current jobs. Ask the Chief for one below.`}
            </p>
          ) : null}
        </div>
        {finished.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 py-3 text-sm text-muted-foreground">
            <span className="font-medium">{gt`Finished today`}</span>
            {finished.map((job) => (
              <span key={job.id} className="flex items-center gap-1.5">
                <CheckIcon className="size-3.5 text-success" />
                {job.title}, {formatClock(job.settledAt!)}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div className="px-6 pb-5">
        <Composer
          environmentId={environmentId}
          placeholder={gt`Ask the Chief to change the plan, for example “run the build first”`}
          onSend={tell}
        />
      </div>
    </>
  );
}

export function BoardPage() {
  const gt = useGT();
  const { environmentId, snapshot, error } = useJobs();
  const next = snapshot?.tasks.find((task) => jobColumn(task) === "waiting");
  const ready = environmentId !== null && snapshot !== null;
  return (
    <PageShell
      area="board"
      title={gt`Board`}
      subtitle={
        snapshot?.held
          ? gt`Everything is stopped`
          : next
            ? gt`Next up: ${{ task: next.title }}`
            : gt`Nothing is in line`
      }
      actions={ready ? <MemoryUse environmentId={environmentId} /> : null}
    >
      {ready ? (
        <BoardContent environmentId={environmentId} snapshot={snapshot} />
      ) : (
        <p className="p-8 text-center text-sm text-muted-foreground">
          {error ?? gt`Waiting for this computer to connect…`}
        </p>
      )}
    </PageShell>
  );
}
