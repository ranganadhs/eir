import { jobColumn } from "@t3tools/client-runtime/jobs";
import { type EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { useJobs } from "../jobs/useJobs";
import { PAUSED_SCHEDULES_KEY } from "./preferences";
import { useThreadsOutsideJobs } from "./shellData";

const PausedSchedules = Schema.Array(Schema.String);

function useScheduledTasks(environmentId: EnvironmentId) {
  return useEnvironmentQuery(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }))
    .data?.tasks;
}

export function StopEverythingDialog({
  environmentId,
  open,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-125">
        <StopEverythingBody environmentId={environmentId} close={() => onOpenChange(false)} />
      </DialogPopup>
    </Dialog>
  );
}

function StopEverythingBody({
  environmentId,
  close,
}: {
  readonly environmentId: EnvironmentId;
  readonly close: () => void;
}) {
  const gt = useGT();
  const { snapshot } = useJobs();
  const tasks = snapshot?.tasks ?? [];
  const runningTasks = tasks.filter((task) => jobColumn(task) === "running");
  const runningThreads = useThreadsOutsideJobs(tasks).running.filter(
    (thread) => thread.environmentId === environmentId,
  );
  const schedules = useScheduledTasks(environmentId);
  const stopAll = useAtomCommand(serverEnvironment.stopAllJobs, { reportFailure: false });
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const [pauseSchedules, setPauseSchedules] = useState(true);
  const [busy, setBusy] = useState(false);
  const count = runningTasks.length + runningThreads.length;
  const rows = [
    ...runningTasks.map((task) => ({ key: task.id, title: task.title })),
    ...runningThreads.map((thread) => ({ key: thread.id, title: thread.title })),
  ];

  const stop = async () => {
    setBusy(true);
    const stopped = await stopAll({ environmentId, input: {} });
    const interrupted = await Promise.all(
      runningThreads.map((thread) =>
        interrupt({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        }),
      ),
    );
    const paused: string[] = [];
    let failed = stopped._tag === "Failure" || interrupted.some((r) => r._tag === "Failure");
    if (pauseSchedules) {
      for (const schedule of schedules?.filter((entry) => entry.enabled) ?? []) {
        const result = await setEnabled({
          environmentId,
          input: { id: schedule.id, enabled: false },
        });
        if (result._tag === "Success") paused.push(schedule.id);
        else failed = true;
      }
      const earlier = getLocalStorageItem(PAUSED_SCHEDULES_KEY, PausedSchedules) ?? [];
      setLocalStorageItem(PAUSED_SCHEDULES_KEY, [...earlier, ...paused], PausedSchedules);
    }
    setBusy(false);
    if (failed) {
      toastManager.add({ type: "error", title: gt`Some work could not be stopped` });
      return;
    }
    close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Stop everything?</T>
        </DialogTitle>
        <DialogDescription>
          {count === 0
            ? gt`Nothing is running now. Nothing new starts until you say so.`
            : count === 1
              ? gt`1 running task will stop at its next safe point. Finished work stays, and nothing new starts until you say so.`
              : gt`${{ count }} running tasks will stop at their next safe point. Finished work stays, and nothing new starts until you say so.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {rows.length === 0 ? null : (
          <ul className="max-h-60 divide-y overflow-y-auto border-y">
            {rows.map((row) => (
              <li key={row.key} className="flex h-10 items-center gap-2.5 text-sm">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />
                <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
                <span className="shrink-0 text-sm text-muted-foreground">
                  <T>Can continue</T>
                </span>
              </li>
            ))}
          </ul>
        )}
        <label className="mt-4 flex items-center gap-2.5 text-sm">
          <Checkbox
            checked={pauseSchedules}
            onCheckedChange={(checked) => setPauseSchedules(checked === true)}
          />
          <T>Also pause schedules</T>
        </label>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="secondary" onClick={close}>
          <T>Keep running</T>
        </Button>
        <Button variant="destructive" disabled={busy} onClick={() => void stop()}>
          <T>Stop everything</T>
        </Button>
      </DialogFooter>
    </>
  );
}

/** Lets tasks start again, and switches back on the schedules the stop switched off. */
export function useStartAgain(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const startAgain = useAtomCommand(serverEnvironment.startJobsAgain, { reportFailure: false });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  return async () => {
    if (environmentId === null) return;
    const started = await startAgain({ environmentId, input: {} });
    const remaining: string[] = [];
    for (const id of getLocalStorageItem(PAUSED_SCHEDULES_KEY, PausedSchedules) ?? []) {
      const result = await setEnabled({
        environmentId,
        input: { id: ScheduledTaskId.make(id), enabled: true },
      });
      if (result._tag === "Failure") remaining.push(id);
    }
    setLocalStorageItem(PAUSED_SCHEDULES_KEY, remaining, PausedSchedules);
    if (started._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not start tasks again` });
    }
  };
}
