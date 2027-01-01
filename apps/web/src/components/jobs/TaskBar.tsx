import { taskTone } from "@t3tools/client-runtime/jobs";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { jobTaskCan } from "@t3tools/contracts/jobs";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import { useAtomValue } from "@effect/atom-react";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";
import { useState } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { primaryServerProvidersAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ChiefBar } from "./ChiefBar";
import { TONE_TEXT, ToneDot, useControlTasks, useOpenThread, useTaskStatus } from "./jobsUi";
import { TASK_ASIDE_WIDE, useTaskAsideStore } from "./taskAsideStore";
import { useJobDetail } from "./useJobDetail";
import { useSendToThread } from "./useSendToThread";
import { type TaskThread, useIsChiefThread, useTaskThread } from "./useTaskThread";

/** What the Chief handed the task over with. */
function GivenCard(
  props: { readonly environmentId: ScopedThreadRef["environmentId"] } & TaskThread,
) {
  const gt = useGT();
  const detail = useJobDetail(props.environmentId, props.job.id, props.task.id);
  const [open, setOpen] = useState(false);
  const details = detail?.tasks.find(({ id }) => id === props.task.id)?.details;
  if (!details) return null;
  const from = props.task.source.type === "lead" ? gt`From the Chief:` : gt`What it was given:`;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
      className={cn(
        "mx-4 mt-2 rounded-lg border bg-card px-3 py-2 text-start text-xs text-muted-foreground",
        open ? "max-h-60 overflow-y-auto whitespace-pre-wrap" : "truncate",
      )}
    >
      <span className="font-medium text-foreground">{from}</span> {details}
    </button>
  );
}

/** Hand back, restart and hand over, for a sub agent that runs in a thread of its own. */
function SubAgentActions(props: TaskThread & { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { threadRef, task } = props;
  const control = useControlTasks(threadRef.environmentId);
  const shell = useQuietThreadShell(threadRef);
  const providers = useAtomValue(primaryServerProvidersAtom);
  const agent = { threadId: threadRef.threadId };
  // One that runs inside its lead's own agent cannot be directed from outside.
  const ownThread =
    shell !== null &&
    !isProviderNativeSubagentThread({
      lineage: shell.lineage,
      creationSource: shell.source.creationSource,
    });
  const others = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      provider.models.length > 0 &&
      provider.instanceId !== shell?.modelSelection.instanceId,
  );
  return (
    <>
      {task.steppedIn?.includes(threadRef.threadId) ? (
        <Button
          size="xs"
          variant="secondary"
          onClick={() => void control([task], "step_out", undefined, agent)}
        >
          {gt`Hand back`}
        </Button>
      ) : null}
      {ownThread && jobTaskCan(task, "restart_agent") ? (
        <>
          <Button
            size="xs"
            variant="secondary"
            onClick={() => void control([task], "restart_agent", undefined, agent)}
          >
            {gt`Restart`}
          </Button>
          <Menu>
            <MenuTrigger
              render={<Button size="xs" variant="secondary" disabled={others.length === 0} />}
            >
              {gt`Hand over`}
            </MenuTrigger>
            <MenuPopup align="end">
              {others.map((provider) => {
                const model =
                  provider.models.find((entry) => entry.isDefault) ?? provider.models[0]!;
                return (
                  <MenuItem
                    key={provider.instanceId}
                    onClick={() =>
                      void control([task], "hand_over_agent", undefined, {
                        ...agent,
                        modelSelection: { instanceId: provider.instanceId, model: model.slug },
                      })
                    }
                  >
                    {provider.displayName ?? provider.instanceId}, {model.name}
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        </>
      ) : null}
    </>
  );
}

/** The line above a task's conversation: where it sits, how it stands and what can be done. */
function Bar(props: TaskThread & { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { threadRef, job, task, role } = props;
  const environmentId = threadRef.environmentId;
  const shell = useQuietThreadShell(threadRef);
  const control = useControlTasks(environmentId);
  const send = useSendToThread();
  const openThread = useOpenThread(environmentId);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const status = useTaskStatus([task]);
  const wide = useMediaQuery(TASK_ASIDE_WIDE);
  const leadShell = useQuietThreadShell(
    task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId),
  );
  const tone = taskTone(task);
  // A turn that ended with a command still running has not finished; the composer says "Waiting".
  const held = (shell?.source.pendingBackgroundTasks?.length ?? 0) > 0;
  const ran = shell?.source.activityRunStatus ?? null;
  const activity = held && ran !== "running" ? "waiting" : ran;
  const working = activity === "running" || activity === "waiting";
  const action = (value: "pause" | "resume" | "retry", label: string) =>
    jobTaskCan(task, value) ? (
      <Button size="xs" variant="secondary" onClick={() => void control([task], value)}>
        {label}
      </Button>
    ) : null;
  return (
    <div data-task-bar="" className="shrink-0 border-b pb-2">
      <div className="flex min-h-9 flex-wrap items-center gap-2 px-4 pt-2 text-sm">
        <button
          type="button"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() =>
            role === "lead"
              ? void navigate({ to: "/lead" })
              : task.threadId
                ? openThread(task.threadId)
                : undefined
          }
        >
          {role === "lead" ? gt`Chief` : job.title} ›
        </button>
        <span className="min-w-0 truncate font-semibold">
          {role === "lead" ? job.title : formatSubagentDisplayTitle(shell?.title ?? "")}
        </span>
        {role === "lead" ? (
          <span className={cn("flex items-center gap-1.5 text-xs", TONE_TEXT[tone])}>
            <ToneDot tone={tone} />
            {status(task)}
          </span>
        ) : shell ? (
          <span className={cn("text-xs", working ? "text-success" : "text-muted-foreground")}>
            {threadRelationshipStatusLabel(activity ?? shell.source.status)}
          </span>
        ) : null}
        <span className="ml-auto flex items-center gap-1.5">
          {role === "lead" ? (
            <>
              {action("pause", gt`Pause`)}
              {action("resume", gt`Resume`)}
              {action("retry", gt`Retry`)}
              {leadShell ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() =>
                    void send(
                      leadShell,
                      gt`Where does this stand? Say what is done, what is running and what you need from me.`,
                    )
                  }
                >
                  {gt`Nudge`}
                </Button>
              ) : null}
              {jobTaskCan(task, "cancel") ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={() => void control([task], "cancel")}
                >
                  {gt`Cancel`}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <SubAgentActions {...props} />
              {working ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  onClick={() =>
                    void interrupt({ environmentId, input: { threadId: threadRef.threadId } })
                  }
                >
                  {gt`Stop`}
                </Button>
              ) : null}
            </>
          )}
          {wide ? null : (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Task details`}
              onClick={() => useTaskAsideStore.setState({ sheetOpen: true })}
            >
              <PanelRightIcon />
            </Button>
          )}
        </span>
      </div>
      {role === "lead" ? <GivenCard environmentId={environmentId} {...props} /> : null}
    </div>
  );
}

export function TaskBar({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const found = useTaskThread(threadRef);
  const chief = useIsChiefThread(threadRef);
  if (chief) return <ChiefBar />;
  if (threadRef === null || found === null) return null;
  return <Bar {...found} threadRef={threadRef} />;
}
