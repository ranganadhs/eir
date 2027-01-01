import { minutesBetween, settledOutcome, type SettledOutcome } from "@t3tools/client-runtime/jobs";
import { shortFolder } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Job, JobTask } from "@t3tools/contracts/jobs";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, CircleCheckIcon, CircleSlashIcon, CircleXIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PageShell } from "../shell/PageShell";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  formatClock,
  formatGigabytes,
  formatMinutes,
  useControlTasks,
  useOpenJob,
  useOpenThread,
  useToastFailure,
} from "./jobsUi";
import { useJobDetail } from "./useJobDetail";
import { useJobs, useSettledJobs } from "./useJobs";

const PAGE = 100;

const OUTCOME = {
  done: { icon: CircleCheckIcon, className: "text-success" },
  failed: { icon: CircleXIcon, className: "text-destructive" },
  cancelled: { icon: CircleSlashIcon, className: "text-muted-foreground" },
} satisfies Record<SettledOutcome, unknown>;

/** When the last of its tasks ended; a failed job never settles. */
const endedAt = (job: Job) => job.settledAt ?? job.createdAt;

const tookMinutes = (job: Job) => minutesBetween(job.createdAt, Date.parse(endedAt(job)));

function Detail({
  environmentId,
  job,
  tasks,
}: {
  readonly environmentId: EnvironmentId;
  readonly job: Job;
  readonly tasks: ReadonlyArray<JobTask>;
}) {
  const gt = useGT();
  const detail = useJobDetail(environmentId, job.id, endedAt(job));
  const control = useControlTasks(environmentId);
  const openThread = useOpenThread(environmentId);
  const openJob = useOpenJob();
  const toastFailure = useToastFailure();
  const add = useAtomCommand(serverEnvironment.addJobTasks, { reportFailure: false });
  const own = tasks.filter((task) => task.jobId === job.id);
  const thread = own.findLast((task) => task.threadId !== null)?.threadId;
  const peak = Math.max(0, ...own.map((task) => task.peakBytes ?? 0));
  const folder = own.find((task) => task.workspacePath !== null)?.workspacePath;
  const runAgain = async () => {
    if (!detail) return;
    const result = await add({
      environmentId,
      input: {
        title: job.title,
        summary: job.summary,
        tasks: detail.tasks.map((task) => ({
          title: task.title,
          details: task.details,
          kind: task.kind,
          priority: task.priority,
          key: task.id,
          dependsOn: task.dependsOn,
          needsCheck: task.needsCheck,
          ...(task.repositories.length > 0
            ? { repositories: task.repositories }
            : task.projectId
              ? {
                  projectId: task.projectId,
                  ...(task.workspacePath ? { workspacePath: task.workspacePath } : {}),
                }
              : {}),
          ...(task.modelSelection ? { modelSelection: task.modelSelection } : {}),
        })),
      },
    });
    if (result._tag === "Failure") toastFailure(gt`Could not run it again`, result);
    else openJob(result.value.jobId);
  };
  const reopen = async () => {
    await control(own, "retry");
    openJob(job.id);
  };
  const fact = (label: string, value: string) => (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate font-medium">{value}</dd>
    </div>
  );
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div>
        <h2 className="text-lg font-semibold">{job.title}</h2>
        <p className="text-muted-foreground">
          {gt`Finished ${{ day: new Date(endedAt(job)).toLocaleDateString() }} at ${{
            time: formatClock(endedAt(job)),
          }}, took ${{ took: formatMinutes(tookMinutes(job)) }}`}
        </p>
      </div>
      <section>
        <h3 className="font-semibold">{gt`Result`}</h3>
        <p className="mt-1">{job.summary || own.at(-1)?.reason}</p>
      </section>
      <section className="border-t pt-4">
        <h3 className="mb-2 font-semibold">{gt`What happened`}</h3>
        <ul className="flex flex-col gap-1.5">
          {detail?.changes
            .filter((change) => ["done", "failed", "cancelled"].includes(change.to))
            .map((change) => (
              <li key={`${change.taskId}:${change.at}`} className="flex items-start gap-2">
                <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  {detail.tasks.find(({ id }) => id === change.taskId)?.title}: {change.reason}
                </span>
                <span className="text-muted-foreground tabular-nums">{formatClock(change.at)}</span>
              </li>
            ))}
        </ul>
      </section>
      <dl className="flex flex-col gap-2 border-t pt-4">
        {fact(gt`Tasks`, String(own.length))}
        {fact(gt`Most memory used`, peak === 0 ? gt`Not measured` : formatGigabytes(peak))}
        {fact(gt`Workspace`, folder ? shortFolder(folder) : gt`None`)}
      </dl>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {thread ? (
          <Button size="sm" variant="secondary" onClick={() => openThread(thread)}>
            {gt`Open conversation`}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" disabled={!detail} onClick={() => void runAgain()}>
          {gt`Run again`}
        </Button>
        {own.some((task) => task.state === "cancelled" || task.state === "failed") ? (
          <Button size="sm" variant="secondary" onClick={() => void reopen()}>
            {gt`Reopen`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SettledPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { job?: string };
  const { environmentId, snapshot } = useJobs();
  const settled = useSettledJobs(PAGE);
  const [filter, setFilter] = useState<SettledOutcome | "all">("all");
  const [query, setQuery] = useState("");
  const all = (settled?.jobs ?? []).map((job) => ({
    job,
    outcome: settledOutcome((settled?.tasks ?? []).filter((task) => task.jobId === job.id)),
  }));
  const shown = all.filter(
    (entry) =>
      (filter === "all" || entry.outcome === filter) &&
      `${entry.job.title} ${entry.job.summary}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const selected = shown.find(({ job }) => job.id === search.job)?.job ?? shown[0]?.job;
  const days = new Map<string, Array<(typeof shown)[number]>>();
  for (const entry of shown) {
    const day = new Date(endedAt(entry.job)).toDateString();
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  const dayName = (day: string) => {
    const date = new Date(day);
    const ago = Math.round(
      (new Date(new Date().toDateString()).getTime() - date.getTime()) / 86_400_000,
    );
    if (ago === 0) return gt`Today`;
    if (ago === 1) return gt`Yesterday`;
    return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  };
  const filters = [
    { key: "all" as const, label: gt`All` },
    { key: "done" as const, label: gt`Done` },
    { key: "failed" as const, label: gt`Failed` },
    { key: "cancelled" as const, label: gt`Cancelled` },
  ];
  return (
    <PageShell
      area="settled"
      title={gt`Settled`}
      subtitle={gt`Finished jobs: ${{ count: snapshot?.settledCount ?? 0 }}`}
      actions={
        <InputGroup className="w-56 shrink-0">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            size="sm"
            aria-label={gt`Search settled jobs`}
            placeholder={gt`Search settled jobs`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </InputGroup>
      }
      rightPanelLabel={gt`Job details`}
      rightPanel={
        environmentId && selected ? (
          <Detail
            key={selected.id}
            environmentId={environmentId}
            job={selected}
            tasks={settled?.tasks ?? []}
          />
        ) : undefined
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
        <div className="flex gap-1.5 px-2.5" role="group" aria-label={gt`Filter`}>
          {filters.map(({ key, label }) => (
            <Button
              key={key}
              size="xs"
              variant={filter === key ? "secondary" : "outline"}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label} {all.filter((entry) => key === "all" || entry.outcome === key).length}
            </Button>
          ))}
        </div>
        {shown.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">
            {all.length === 0
              ? gt`Finished jobs show here, with their result.`
              : gt`No job matches.`}
          </p>
        ) : null}
        {[...days].map(([day, entries]) => (
          <section key={day}>
            <h2 className="px-2.5 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
              {dayName(day)}
            </h2>
            <ul>
              {entries.map(({ job, outcome }) => {
                const Icon = OUTCOME[outcome].icon;
                return (
                  <li key={job.id}>
                    <button
                      type="button"
                      aria-current={job.id === selected?.id}
                      onClick={() => void navigate({ to: "/settled", search: { job: job.id } })}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg p-2.5 text-start text-sm",
                        job.id === selected?.id ? "bg-accent" : "hover:bg-accent/60",
                      )}
                    >
                      <Icon className={cn("size-4.5 shrink-0", OUTCOME[outcome].className)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{job.title}</span>
                        <span className="block truncate text-muted-foreground">
                          {job.summary ||
                            settled?.tasks.findLast((task) => task.jobId === job.id)?.reason}
                        </span>
                      </span>
                      <span className="text-end text-xs text-muted-foreground tabular-nums">
                        <span className="block">{formatClock(endedAt(job))}</span>
                        <span className="block">{formatMinutes(tookMinutes(job))}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </PageShell>
  );
}
