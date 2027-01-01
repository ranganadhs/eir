import { taskTone } from "@t3tools/client-runtime/jobs";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { findLatestTaskList } from "../../session-logic";
import {
  useQuietThreadProjection,
  useThreadCheckpointSummaries,
  useThreadShell,
} from "../../state/entities";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { AgentElapsed } from "../chat/AgentElapsed";
import { toSubagentElapsedInput } from "../chat/threadSubagentsPanel.logic";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { formatGigabytes, TaskNeedsCard, ToneDot, useOpenThread, useTaskStatus } from "./jobsUi";
import { TASK_ASIDE_WIDE, useTaskAsideStore } from "./taskAsideStore";
import { type SubAgent, useSubAgents } from "./useSubAgents";
import { type TaskThread, useIsChiefThread, useTaskThread } from "./useTaskThread";
import { LeadPanel } from "./LeadPanel";
import { TaskFolder } from "./TaskFolder";
import { useJobs } from "./useJobs";

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-xs font-semibold text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Muted({ children }: { readonly children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

function AgentRows(props: {
  readonly agents: ReadonlyArray<SubAgent>;
  readonly current?: string;
  readonly onOpen: (threadId: SubAgent["childThreadId"] & string) => void;
}) {
  const gt = useGT();
  if (props.agents.length === 0) return <Muted>{gt`None yet.`}</Muted>;
  return (
    <ul className="-mx-2 flex flex-col">
      {props.agents.map((agent) => (
        <li key={agent.key}>
          <button
            type="button"
            disabled={agent.childThreadId === null}
            aria-current={agent.childThreadId === props.current ? "page" : undefined}
            onClick={() => agent.childThreadId && props.onOpen(agent.childThreadId)}
            className={cn(
              "flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs",
              agent.childThreadId === props.current ? "bg-accent" : "enabled:hover:bg-accent/60",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "mt-1 size-2 shrink-0 rounded-full",
                agent.active
                  ? "bg-success"
                  : agent.status === "failed"
                    ? "bg-destructive"
                    : "bg-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{agent.title}</span>
              {agent.note ? (
                <span className="block truncate text-muted-foreground">{agent.note}</span>
              ) : null}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              <AgentElapsed agent={toSubagentElapsedInput(agent)} compact />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Plan({
  threadRef,
  task,
}: { readonly threadRef: ScopedThreadRef } & Pick<TaskThread, "task">) {
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const steps = findLatestTaskList(projection)?.steps ?? [];
  const done = steps.filter((step) => step.status === "completed").length;
  return (
    <Section
      title={steps.length === 0 ? gt`Plan` : gt`Plan: ${{ done }} of ${{ total: steps.length }}`}
    >
      {steps.length === 0 ? (
        <Muted>{task.threadId === null ? gt`No agent yet.` : gt`No plan shown yet.`}</Muted>
      ) : (
        <ol className="flex flex-col gap-1 text-xs">
          {steps.map((step) => (
            <li key={step.id} className="flex gap-2">
              <span
                aria-hidden
                className={cn(
                  "w-3 shrink-0 text-center",
                  step.status === "completed" ? "text-success" : "text-muted-foreground",
                )}
              >
                {step.status === "completed" ? "✓" : step.status === "running" ? "●" : "○"}
              </span>
              <span className="min-w-0 flex-1">{step.text}</span>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

function Changes({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const files = new Map<string, { additions: number; deletions: number }>();
  for (const summary of useThreadCheckpointSummaries(threadRef)) {
    for (const file of summary.files) {
      const sum = files.get(file.path) ?? { additions: 0, deletions: 0 };
      files.set(file.path, {
        additions: sum.additions + file.additions,
        deletions: sum.deletions + file.deletions,
      });
    }
  }
  if (files.size === 0) return <Muted>{gt`No files changed yet.`}</Muted>;
  return (
    <ul className="flex flex-col gap-1 text-xs">
      {[...files].map(([path, sum]) => (
        <li key={path} className="flex gap-2">
          <span className="min-w-0 flex-1 truncate">{path.slice(path.lastIndexOf("/") + 1)}</span>
          <span className="text-success tabular-nums">+{sum.additions}</span>
          <span className="text-destructive tabular-nums">−{sum.deletions}</span>
        </li>
      ))}
    </ul>
  );
}

function LeadSide(props: TaskThread & { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef, task } = props;
  const openThread = useOpenThread(threadRef.environmentId);
  const agents = useSubAgents(threadRef);
  const status = useTaskStatus([task]);
  return (
    <>
      {task.state === "waiting_for_approval" ||
      task.state === "checking" ||
      task.state === "failed" ? (
        <TaskNeedsCard environmentId={threadRef.environmentId} job={undefined} task={task} inTask />
      ) : null}
      {task.wait || task.lastCheck?.helped === null ? (
        <p className="flex items-start gap-2 text-xs">
          <span className="pt-1">
            <ToneDot tone={taskTone(task)} />
          </span>
          {task.lastCheck?.helped === null ? task.lastCheck.finding : status(task)}
        </p>
      ) : null}
      <Plan threadRef={threadRef} task={task} />
      <Section title={gt`Sub agents: open to watch`}>
        <AgentRows agents={agents} onOpen={openThread} />
      </Section>
      <Section title={gt`Workspace`}>
        <TaskFolder environmentId={threadRef.environmentId} task={task} />
        <Changes threadRef={threadRef} />
        <Muted>{gt`Memory reserved: ${{ size: formatGigabytes(task.weightBytes) }}`}</Muted>
      </Section>
    </>
  );
}

function SubSide(props: TaskThread & { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef, task } = props;
  const openThread = useOpenThread(threadRef.environmentId);
  const shell = useThreadShell(threadRef);
  const parentRef = scopeThreadRef(
    threadRef.environmentId,
    shell?.lineage.parentThreadId ?? task.threadId!,
  );
  const siblings = useSubAgents(parentRef);
  const asked = siblings.find((agent) => agent.childThreadId === threadRef.threadId)?.subagent
    ?.prompt;
  return (
    <>
      <Section title={gt`What it was asked`}>
        <p className="max-h-48 overflow-y-auto text-xs whitespace-pre-wrap text-muted-foreground">
          {asked || gt`Not recorded.`}
        </p>
      </Section>
      <Section title={gt`Files changed`}>
        <Changes threadRef={threadRef} />
      </Section>
      <Section title={gt`Same task`}>
        <AgentRows agents={siblings} current={threadRef.threadId} onOpen={openThread} />
      </Section>
    </>
  );
}

function Frame(props: {
  readonly threadRef: ScopedThreadRef;
  readonly label: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const wide = useMediaQuery(TASK_ASIDE_WIDE);
  const sheetOpen = useTaskAsideStore((state) => state.sheetOpen);
  const chatPanelOpen = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, props.threadRef).isOpen,
  );
  const content = <div className="flex flex-col gap-5">{props.children}</div>;
  if (!wide) {
    return (
      <Sheet
        open={sheetOpen}
        onOpenChange={(open) => useTaskAsideStore.setState({ sheetOpen: open })}
      >
        <SheetPopup side="right" className="w-79">
          <SheetTitle className="sr-only">{props.label}</SheetTitle>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{content}</div>
        </SheetPopup>
      </Sheet>
    );
  }
  // The conversation's own panel (diff, terminal, files) takes the space when it is open.
  if (chatPanelOpen) return null;
  return (
    <aside
      aria-label={props.label}
      className={cn(
        // The chat's panel toggles sit over this corner.
        "flex shrink-0 flex-col overflow-y-auto border-l bg-sidebar p-4 pt-(--workspace-topbar-height)",
        props.className,
      )}
    >
      {content}
    </aside>
  );
}

function Panel(props: TaskThread & { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  return (
    <Frame threadRef={props.threadRef} label={gt`Task details`} className="w-72">
      {props.role === "lead" ? <LeadSide {...props} /> : <SubSide {...props} />}
    </Frame>
  );
}

export function TaskAside({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const found = useTaskThread(threadRef);
  const chief = useIsChiefThread(threadRef);
  const { snapshot } = useJobs();
  if (chief && snapshot !== null) {
    return (
      <Frame threadRef={threadRef} label={gt`Task leads`} className="w-79">
        <LeadPanel environmentId={threadRef.environmentId} snapshot={snapshot} />
      </Frame>
    );
  }
  if (found === null) return null;
  return <Panel key={threadRef.threadId} {...found} threadRef={threadRef} />;
}
