import {
  chosenProcesses,
  gigabytes,
  idleDuration,
  memoryProcessKey,
  shortFolder,
  totalBytes,
} from "@t3tools/client-runtime/memory";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemoryGroup, MemoryProcess, MemorySnapshot } from "@t3tools/contracts/memory";
import { T, useGT } from "gt-react";
import { MemoryStickIcon } from "lucide-react";
import { type CSSProperties, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Skeleton } from "../ui/skeleton";
import { MemoryTimeline, useMemoryTasks } from "./MemoryTimeline";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const GiB = 1024 ** 3;

function ProcessRow({
  process,
  devServer,
  checked,
  disabled,
  onCheck,
  onForce,
}: {
  readonly process: MemoryProcess;
  readonly devServer: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheck: (checked: boolean) => void;
  readonly onForce: () => void;
}) {
  const gt = useGT();
  const idle = idleDuration(process.idleSeconds);
  const count = idle.value;
  const why = [
    process.folder === null ? null : gt`In ${{ folder: shortFolder(process.folder) }}`,
    process.reason === "left-by-eir"
      ? gt`Left open by work Eir started`
      : gt`Its parent process has ended`,
    count === 0
      ? null
      : idle.unit === "days"
        ? gt`idle ${{ count }} days`
        : idle.unit === "hours"
          ? gt`idle ${{ count }} hours`
          : gt`idle ${{ count }} minutes`,
    gt`process ${{ pid: String(process.pid) }}`,
  ].filter((part) => part !== null);
  return (
    <li className="flex items-center gap-3 border-t py-2.25">
      <Checkbox
        aria-label={gt`Close ${{ name: process.name }}`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheck(Boolean(next))}
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <span className="truncate">{process.name}</span>
          {devServer ? (
            <Badge variant="secondary">
              <T>Dev server</T>
            </Badge>
          ) : null}
          {process.asked ? (
            <Badge variant="warning">
              <T>Still running</T>
            </Badge>
          ) : null}
        </p>
        <p className="truncate text-sm text-muted-foreground">{why.join(", ")}</p>
      </div>
      {process.asked ? (
        <Button size="sm" variant="destructive-outline" disabled={disabled} onClick={onForce}>
          <T>Force close</T>
        </Button>
      ) : null}
      <span className="text-sm font-semibold tabular-nums">{gigabytes(process.bytes)} GB</span>
    </li>
  );
}

function GroupName({ group }: { readonly group: MemoryGroup }) {
  if (group.kind === "system") return <T>System</T>;
  if (group.kind === "eir") return "Eir";
  if (group.kind === "agents") return <T>Agents and their tools</T>;
  if (group.kind === "old") return <T>Old processes</T>;
  if (group.kind === "dev-servers") return <T>Dev servers</T>;
  return group.name;
}

const SHOWN_GROUPS = 5;

function Groups({
  groups,
  mac,
}: {
  readonly groups: ReadonlyArray<MemoryGroup>;
  readonly mac: boolean;
}) {
  const rest = groups.slice(SHOWN_GROUPS);
  return (
    <section className="px-6 pt-4.5 pb-4">
      <h2 className="flex justify-between pb-2.75 text-sm font-semibold">
        {mac ? <T>Your apps and macOS</T> : <T>Your apps and system</T>}
        <span className="tabular-nums">{gigabytes(totalBytes(groups))} GB</span>
      </h2>
      <ul>
        {groups.slice(0, SHOWN_GROUPS).map((group) => (
          <li
            key={`${group.kind}:${group.name}`}
            className="flex justify-between gap-3 border-t py-2 text-sm"
          >
            <span className="min-w-0 truncate text-muted-foreground">
              <GroupName group={group} />
            </span>
            <span className="font-semibold tabular-nums">{gigabytes(group.bytes)} GB</span>
          </li>
        ))}
        {rest.length === 0 ? null : (
          <li className="flex justify-between gap-3 border-t py-2 text-sm">
            <span className="text-muted-foreground">
              <T>Others</T>
            </span>
            <span className="font-semibold tabular-nums">{gigabytes(totalBytes(rest))} GB</span>
          </li>
        )}
      </ul>
    </section>
  );
}

function MemoryLoaded({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: MemorySnapshot;
}) {
  const gt = useGT();
  const tasks = useMemoryTasks(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const closeProcesses = useAtomCommand(serverEnvironment.closeProcesses);
  const canClose = useAtomValue(serverEnvironment.closeProcesses.permissionAtom(environmentId));
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [forcing, setForcing] = useState<MemoryProcess | null>(null);
  const [closing, setClosing] = useState(false);
  const list = useRef<HTMLElement>(null);

  const chosen = chosenProcesses(snapshot, unticked, ticked);
  const count = chosen.length;
  const disabled = !canClose || closing;

  const close = async (processes: ReadonlyArray<MemoryProcess>, force: boolean) => {
    setClosing(true);
    const result = await closeProcesses({
      environmentId,
      input: { targets: processes.map(({ pid, startedAt }) => ({ pid, startedAt })), force },
    });
    setClosing(false);
    if (result._tag === "Failure") return;
    const { results } = result.value;
    if (results.some((entry) => entry.outcome === "refused")) {
      toastManager.add({
        type: "warning",
        title: gt`Some processes were left alone`,
        description: gt`They changed since the list was made.`,
      });
    }
    if (results.some((entry) => entry.outcome === "running")) {
      toastManager.add({
        type: "warning",
        title: gt`A process is still running`,
        description: gt`It was asked to close. You can force it from the list.`,
      });
    }
  };

  const tick = (process: MemoryProcess, devServer: boolean, checked: boolean) => {
    const key = memoryProcessKey(process);
    const next = new Set(devServer ? ticked : unticked);
    if (checked === devServer) next.add(key);
    else next.delete(key);
    (devServer ? setTicked : setUnticked)(next);
  };
  const rows = (processes: ReadonlyArray<MemoryProcess>, devServer: boolean) =>
    processes.map((process) => {
      const key = memoryProcessKey(process);
      return (
        <ProcessRow
          key={key}
          process={process}
          devServer={devServer}
          checked={devServer ? ticked.has(key) : !unticked.has(key)}
          disabled={disabled}
          onCheck={(checked) => tick(process, devServer, checked)}
          onForce={() => setForcing(process)}
        />
      );
    });

  const tasksBytes = totalBytes(
    tasks.flatMap((task) => (task.kind === "running" || task.kind === "checking" ? [task] : [])),
  );
  const freeForTasks = Math.max(0, snapshot.freeBytes - settings.memoryKeepFreeGb * GiB);
  const waiting = tasks.find((task) => task.kind === "waiting");

  const banner =
    count === 0 ? null : (
      <div className="flex h-[88px] items-center justify-between gap-3 overflow-hidden rounded-lg border border-dashed border-warning bg-card px-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            {count === 1
              ? gt`Close 1 old process to get ${{ size: gigabytes(totalBytes(chosen)) }} GB more`
              : gt`Close ${{ count }} old processes to get ${{ size: gigabytes(totalBytes(chosen)) }} GB more`}
          </p>
          <p className="truncate text-sm text-muted-foreground">
            {snapshot.level !== "normal" && waiting !== undefined
              ? gt`${{ title: waiting.title }} is waiting for memory.`
              : gt`Nothing is closed without your yes.`}
          </p>
        </div>
        <div className="flex shrink-0 gap-2.5">
          <Button
            size="sm"
            variant="warning"
            disabled={disabled}
            onClick={() => void close(chosen, false)}
          >
            {gt`Close all ${{ count }}`}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => list.current?.scrollIntoView({ block: "start" })}
          >
            <T context="pick which processes to close">Choose</T>
          </Button>
        </div>
      </div>
    );

  return (
    <>
      <MemoryHeader
        summary={gt`Tasks use ${{ used: gigabytes(tasksBytes) }} of ${{ total: gigabytes(tasksBytes + freeForTasks) }} GB, ${{ free: gigabytes(freeForTasks) }} GB is free`}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {snapshot.level === "normal" ? null : (
          <p className="border-b px-6 py-2 text-sm text-warning-foreground">
            <T>This machine is low on memory. New tasks wait until it recovers.</T>
          </p>
        )}
        <MemoryTimeline tasks={tasks} budgetBytes={tasksBytes + freeForTasks} banner={banner} />
        {snapshot.supported ? (
          <div className="grid items-start md:grid-cols-2">
            <section ref={list} className="px-6 pt-4.5 pb-4">
              <h2 className="flex justify-between pb-2.75 text-sm font-semibold text-warning">
                <T>Old processes</T>
                <span className="text-foreground tabular-nums">
                  {gigabytes(totalBytes(snapshot.stale))} GB
                </span>
              </h2>
              {snapshot.scanError !== null ? (
                <p className="border-t py-3 text-sm text-destructive-foreground">
                  {snapshot.scanError}
                </p>
              ) : snapshot.stale.length + snapshot.devServers.length === 0 ? (
                <p className="border-t py-3 text-sm text-muted-foreground">
                  <T>Nothing old to close. A process is listed after 10 idle minutes.</T>
                </p>
              ) : (
                <ul>
                  {rows(snapshot.stale, false)}
                  {rows(snapshot.devServers, true)}
                </ul>
              )}
              <p className="border-t pt-3 text-xs text-muted-foreground">
                <T>
                  Eir never closes apps in use, dev servers in use or running agents without your
                  yes.
                </T>
              </p>
              {chosen.length === 0 ? null : (
                <Button
                  className="mt-3"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void close(chosen, false)}
                >
                  {gt`Close ${{ count }} selected`}
                </Button>
              )}
            </section>
            <Groups groups={snapshot.groups} mac />
          </div>
        ) : (
          <p className="px-6 py-4 text-sm text-muted-foreground">
            <T>Old processes cannot be listed on this kind of machine yet.</T>
          </p>
        )}
      </div>

      <div className="grid shrink-0 gap-x-9 gap-y-3 border-t px-6 py-4 md:grid-cols-2">
        <div className="grid gap-1.5">
          <label className="flex justify-between text-sm font-semibold" htmlFor="memory-keep-free">
            <T>Always keep free for me</T>
            <span className="tabular-nums">{settings.memoryKeepFreeGb} GB</span>
          </label>
          <input
            className="settings-slider w-full"
            id="memory-keep-free"
            type="range"
            min={1}
            max={8}
            step={1}
            disabled={!canSave}
            value={settings.memoryKeepFreeGb}
            style={
              {
                "--settings-slider-progress": `${((settings.memoryKeepFreeGb - 1) / 7) * 100}%`,
              } as CSSProperties
            }
            onChange={(event) =>
              updateSettings({ memoryKeepFreeGb: Number(event.currentTarget.value) })
            }
          />
          <p className="text-xs text-muted-foreground">
            <T>From 1 to 8 GB. A higher value means fewer tasks at once.</T>
          </p>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold">
              <T>Hold tasks that may not fit</T>
            </p>
            <p className="text-xs text-muted-foreground">
              <T>Off: tasks start at once and wait only when the Mac is low on memory.</T>
            </p>
          </div>
          <Switch
            variant="success"
            aria-label={gt`Hold tasks that may not fit`}
            checked={settings.memoryCheckBeforeTask}
            disabled={!canSave}
            onCheckedChange={(checked) =>
              updateSettings({ memoryCheckBeforeTask: Boolean(checked) })
            }
          />
        </div>
      </div>

      <AlertDialog open={forcing !== null} onOpenChange={(open) => !open && setForcing(null)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Force ${{ name: forcing?.name ?? "" }} to close?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>It did not close when asked. Forcing it loses anything it has not saved.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogClose
              render={<Button variant="destructive" />}
              onClick={() => forcing && void close([forcing], true)}
            >
              <T>Force close</T>
            </AlertDialogClose>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function MemoryHeader({ summary }: { readonly summary?: string }) {
  return (
    <WorkspacePageHeader electron={isElectron} className="border-b">
      <h1 className="text-base font-semibold">
        <T>Memory</T>
      </h1>
      {summary === undefined ? null : (
        <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{summary}</p>
      )}
    </WorkspacePageHeader>
  );
}

function MemoryLoading() {
  const gt = useGT();
  return (
    <div className="min-h-0 flex-1 overflow-hidden" role="status" aria-label={gt`Reading memory`}>
      <div className="flex h-[440px] flex-col justify-end gap-3 border-b px-6 pb-8">
        <p className="m-auto text-sm text-muted-foreground">
          <T>Reading memory and running processes…</T>
        </p>
        <Skeleton className="h-16 w-1/2" />
        <Skeleton className="h-24 w-2/3" />
      </div>
      <div className="grid gap-x-9 px-6 pt-5 md:grid-cols-2">
        {[0, 1].map((column) => (
          <div key={column} className="grid gap-4">
            <Skeleton className="h-4 w-32" />
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-5" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function MemoryPage() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.memoryLive({ environmentId, input: {} }),
  );
  return (
    <SidebarInset
      {...workspaceAreaProps("memory", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {environmentId !== null && data !== null ? (
        <MemoryLoaded environmentId={environmentId} snapshot={data} />
      ) : (
        <>
          <MemoryHeader />
          {error === null ? (
            <MemoryLoading />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MemoryStickIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`Memory is not available`}</EmptyTitle>
                <EmptyDescription>{error}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </>
      )}
    </SidebarInset>
  );
}
