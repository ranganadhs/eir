import { type JobTone, taskTone } from "@t3tools/client-runtime/jobs";
import { memoryProcessKey, totalBytes } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobsSnapshot, JobTask } from "@t3tools/contracts/jobs";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { directChats, groupTaskLeads, type LeadRow } from "./chiefGroups.logic";
import {
  formatClock,
  formatGigabytes,
  ToneDot,
  useOpenJob,
  useOpenThread,
  useTaskStatus,
  useToastFailure,
} from "./jobsUi";
import { useSettledJobs } from "./useJobs";
import { subAgentShells } from "./useTaskThread";

const GiB = 1024 ** 3;

function Memory({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const keepFreeGb = useEnvironmentSettings(environmentId, (settings) => settings.memoryKeepFreeGb);
  const { data: snapshot } = useEnvironmentQuery(
    serverEnvironment.memoryLive({ environmentId, input: {} }),
  );
  const close = useAtomCommand(serverEnvironment.closeProcesses, { reportFailure: false });
  const toastFailure = useToastFailure();
  const navigate = useNavigate();
  if (snapshot === null) {
    return <p className="text-xs text-muted-foreground">{gt`Reading memory…`}</p>;
  }
  const eir = totalBytes(snapshot.groups.filter(({ kind }) => kind === "eir" || kind === "agents"));
  const kept = Math.min(keepFreeGb * GiB, snapshot.freeBytes);
  const free = Math.max(0, snapshot.freeBytes - kept - snapshot.reservedBytes);
  const parts = [
    {
      label: gt`Your apps and the system`,
      bytes: Math.max(0, snapshot.totalBytes - snapshot.freeBytes - eir),
      color: "bg-muted-foreground",
    },
    { label: gt`Kept free for you`, bytes: kept, color: "bg-muted-foreground/48" },
    { label: gt`Eir and its tasks`, bytes: eir + snapshot.reservedBytes, color: "bg-success" },
    { label: gt`Free for tasks`, bytes: free, color: "bg-muted" },
  ];
  const stale = snapshot.stale;
  const closeStale = async () => {
    const result = await close({
      environmentId,
      input: {
        targets: stale.map(({ pid, startedAt }) => ({ pid, startedAt })),
        force: false,
      },
    });
    if (result._tag === "Failure") toastFailure(gt`Could not close them`, result);
  };
  return (
    <>
      <section className="flex flex-col gap-2.5">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-semibold text-muted-foreground">{gt`Memory`}</h2>
          <span className="text-xs text-muted-foreground">
            {gt`${{ size: Math.round(snapshot.totalBytes / GiB) }} GB machine`}
          </span>
        </div>
        <div className="flex h-2 gap-px overflow-hidden rounded-md">
          {parts.map((part) => (
            <div
              key={part.label}
              className={part.color}
              style={{ width: `${(part.bytes / snapshot.totalBytes) * 100}%` }}
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {gt`${{ size: formatGigabytes(free) }} free for tasks`}
        </p>
      </section>
      {stale.length === 0 ? null : (
        <section className="order-last flex flex-col gap-2 border-t pt-4">
          <h2 className="text-sm font-semibold text-warning">{gt`Also needs you`}</h2>
          <p className="text-xs">
            {gt`Close old processes (${{ count: stale.length }})? They hold ${{ size: formatGigabytes(totalBytes(stale)) }}.`}
          </p>
          <ul className="text-xs text-muted-foreground">
            {stale.slice(0, 3).map((process) => (
              <li key={memoryProcessKey(process)} className="truncate">
                {process.name}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button size="sm" variant="warning" onClick={() => void closeStale()}>
              {gt`Close all ${{ count: stale.length }}`}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void navigate({ to: "/memory" })}>
              {gt`Choose`}
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

function Row(props: {
  readonly tone: JobTone;
  readonly title: string;
  readonly note: string;
  readonly trailing: ReactNode;
  readonly onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={props.onOpen}
        className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs hover:bg-accent/60"
      >
        <span className="pt-1">
          <ToneDot tone={props.tone} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{props.title}</span>
          <span className="block truncate text-muted-foreground">{props.note}</span>
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{props.trailing}</span>
      </button>
    </li>
  );
}

function Group(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="text-xs font-semibold text-muted-foreground">{props.title}</h2>
      <ul className="-mx-2 flex flex-col">{props.children}</ul>
    </section>
  );
}

function TaskLeads(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: JobsSnapshot;
}) {
  const gt = useGT();
  const { environmentId, snapshot } = props;
  const openThread = useOpenThread(environmentId);
  const openJob = useOpenJob();
  const shells = useQuietThreadShells();
  const settled = useSettledJobs(20);
  const status = useTaskStatus(snapshot.tasks);
  // The minute is UTC without its zone, which would otherwise read as local time.
  const today = new Date(`${useNowMinute()}Z`).toDateString();
  const { needsYou, working, doneToday } = groupTaskLeads(snapshot, settled, today);
  const chats = directChats(
    shells.filter((shell) => shell.environmentId === environmentId),
    [...snapshot.tasks, ...(settled?.tasks ?? [])],
  );
  const agents = (task: JobTask) =>
    task.threadId === null ? 0 : subAgentShells(task.threadId, environmentId, shells).length;
  const row = ({ job, task }: LeadRow, done = false) => {
    const message = shells.find(({ id }) => id === task.threadId)?.source.latestVisibleMessage;
    const said = message?.role === "assistant" ? message.text.split("\n")[0] : undefined;
    const count = agents(task);
    return (
      <Row
        key={job.id}
        tone={taskTone(task)}
        title={job.title}
        note={
          task.lastCheck?.helped === null
            ? task.lastCheck.finding
            : done
              ? (said ?? task.reason)
              : task.state === "running"
                ? (said ?? status(task))
                : status(task)
        }
        trailing={
          done && task.finishedAt ? formatClock(task.finishedAt) : count === 0 ? null : count
        }
        onOpen={() => (task.threadId ? openThread(task.threadId) : openJob(job.id))}
      />
    );
  };
  return (
    <>
      {needsYou.length > 0 ? (
        <Group title={gt`Needs you: ${{ count: needsYou.length }}`}>
          {needsYou.map((entry) => row(entry))}
        </Group>
      ) : null}
      <Group title={gt`Working: ${{ count: working.length }}`}>
        {working.map((entry) => row(entry))}
        {working.length === 0 ? (
          <li className="px-2 text-xs text-muted-foreground">{gt`Nothing is running.`}</li>
        ) : null}
      </Group>
      {doneToday.length > 0 ? (
        <Group title={gt`Done today: ${{ count: doneToday.length }}`}>
          {doneToday.map((entry) => row(entry, true))}
        </Group>
      ) : null}
      {chats.length > 0 ? (
        <Group title={gt`Direct chats`}>
          {chats.map((chat) => (
            <Row
              key={chat.id}
              tone={chat.runtime?.status === "running" ? "running" : "waiting"}
              title={chat.title}
              note={gt`No task lead`}
              trailing={formatClock(chat.latestUserMessageAt!)}
              onOpen={() => openThread(chat.id)}
            />
          ))}
        </Group>
      ) : null}
    </>
  );
}

/** What the Chief shows beside its conversation: its task leads, your own chats, and memory. */
export function LeadPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: JobsSnapshot;
}) {
  return (
    <div className="flex flex-col gap-4">
      <TaskLeads environmentId={props.environmentId} snapshot={props.snapshot} />
      <div className="flex flex-col gap-4 border-t pt-4">
        <Memory environmentId={props.environmentId} />
      </div>
    </div>
  );
}
