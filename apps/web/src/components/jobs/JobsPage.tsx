import { jobProgress, leadingTask, taskTone } from "@t3tools/client-runtime/jobs";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { jobTaskCan, type JobsSnapshot } from "@t3tools/contracts/jobs";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PageShell } from "../shell/PageShell";
import { ThreadListSlot } from "../shell/ThreadListSlot";
import { Button } from "../ui/button";
import { Composer } from "./Composer";
import { JobDetailView } from "./JobDetailView";
import { TONE_TEXT, ToneDot, useControlTasks, useTaskStatus } from "./jobsUi";
import { NewJobDialog } from "./NewJobDialog";
import { useJobDetail } from "./useJobDetail";
import { useJobs } from "./useJobs";
import { useTellLead } from "./useLead";
import { useSendToThread } from "./useSendToThread";

function JobsContent({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: JobsSnapshot;
}) {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/jobs" });
  const navigate = useNavigate();
  const { tell } = useTellLead(environmentId);
  const status = useTaskStatus(snapshot.tasks);
  const send = useSendToThread();
  const control = useControlTasks(environmentId);
  const askChief = async (text: string) => {
    const sent = await tell(text);
    if (sent) await navigate({ to: "/lead" });
    return sent;
  };
  const [adding, setAdding] = useState(false);
  const { jobs, tasks } = snapshot;
  const selected = jobs.find(({ id }) => id === search.job) ?? jobs[0] ?? null;
  // Changes whenever a task of the job moves, gets a check or shows progress.
  const version = tasks
    .filter((task) => task.jobId === selected?.id)
    .map((task) => `${task.id}:${task.state}:${task.stateSince}:${task.lastCheck?.at}`)
    .join();
  const detail = useJobDetail(environmentId, selected?.id ?? null, version);
  const show = (job: string) => void navigate({ to: "/jobs", search: { job } });
  const own = tasks.filter((task) => task.jobId === selected?.id);
  const leading = leadingTask(own);
  // A job of one task with an agent is that agent's conversation. Read from the URL only, so
  // the job list itself never jumps away.
  const onlyThread = search.job === selected?.id && own.length === 1 ? own[0]!.threadId : null;
  const shell = useThreadShell(
    leading?.threadId ? scopeThreadRef(environmentId, leading.threadId) : null,
  );
  if (onlyThread) {
    return (
      <Navigate
        replace
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(environmentId, onlyThread))}
      />
    );
  }
  // What is typed about a job goes to its own agent, or waits with the task until it has one.
  const noteFor = leading && !shell && jobTaskCan(leading, "note") ? leading : null;
  const composer = !selected
    ? { placeholder: gt`Give the Chief a job, or ask about one`, onSend: askChief }
    : shell
      ? {
          placeholder: gt`Message the task lead`,
          onSend: (text: string) => send(shell, text),
        }
      : noteFor
        ? {
            placeholder: gt`No agent yet. This is saved for the task.`,
            onSend: (text: string) => control([noteFor], "note", text),
          }
        : null;
  return (
    <PageShell
      area="jobs"
      title={gt`Jobs`}
      subtitle={gt`Current jobs: ${{ count: jobs.length }}`}
      actions={
        <Button size="sm" variant="warning" onClick={() => setAdding(true)}>
          {gt`New job`}
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex h-1/2 w-full shrink-0 flex-col border-b md:h-auto md:w-72 md:border-e md:border-b-0">
          <ul className="flex max-h-[50%] shrink-0 flex-col gap-1 overflow-y-auto p-3">
            {jobs.map((job) => {
              const leading = leadingTask(tasks.filter((task) => task.jobId === job.id));
              const tone = leading ? taskTone(leading) : "waiting";
              const progress = jobProgress(tasks, job.id);
              return (
                <li key={job.id}>
                  <button
                    type="button"
                    aria-current={job.id === selected?.id}
                    onClick={() => show(job.id)}
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-lg p-2.5 text-start text-sm",
                      job.id === selected?.id ? "bg-accent" : "hover:bg-accent/60",
                    )}
                  >
                    <span className="pt-1.5">
                      <ToneDot tone={tone} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{job.title}</span>
                      <span
                        className={cn(
                          "block truncate text-xs",
                          tone === "running" || tone === "done"
                            ? "text-muted-foreground"
                            : TONE_TEXT[tone],
                        )}
                      >
                        {leading ? status(leading) : gt`Cancelled`}
                      </span>
                    </span>
                    <span className="self-end text-xs text-muted-foreground">
                      {gt`${{ done: progress.done }} of ${{ total: progress.total }}`}
                    </span>
                  </button>
                </li>
              );
            })}
            {jobs.length === 0 ? (
              <li className="p-2.5 text-sm text-muted-foreground">{gt`No current jobs.`}</li>
            ) : null}
          </ul>
          <h2 className="border-t px-5 pt-3 pb-1 text-xs font-medium text-muted-foreground">
            {gt`Threads`}
          </h2>
          <ThreadListSlot className="min-h-0 flex-1" />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {selected && detail ? (
              <JobDetailView
                environmentId={environmentId}
                job={selected}
                detail={detail}
                tasks={tasks}
              />
            ) : selected ? null : (
              <p className="px-6 py-16 text-center text-sm text-muted-foreground">
                {gt`Jobs you or the Chief start show here, step by step. Start one with New job.`}
              </p>
            )}
          </div>
          {composer ? (
            <div className="px-6 pb-5">
              <Composer
                key={selected?.id ?? ""}
                environmentId={environmentId}
                placeholder={composer.placeholder}
                onSend={composer.onSend}
              />
            </div>
          ) : null}
        </div>
      </div>
      {adding ? (
        <NewJobDialog
          environmentId={environmentId}
          onClose={() => setAdding(false)}
          onAdded={(job) => {
            setAdding(false);
            show(job);
          }}
        />
      ) : null}
    </PageShell>
  );
}

export function JobsPage() {
  const gt = useGT();
  const { environmentId, snapshot, error } = useJobs();
  if (environmentId === null || snapshot === null) {
    return (
      <PageShell area="jobs" title={gt`Jobs`}>
        <p className="p-8 text-center text-sm text-muted-foreground">
          {error ?? gt`Waiting for this computer to connect…`}
        </p>
      </PageShell>
    );
  }
  return <JobsContent environmentId={environmentId} snapshot={snapshot} />;
}
