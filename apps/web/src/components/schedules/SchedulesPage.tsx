import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { reportedScheduledRunStatus, type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  BrainIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CircleXIcon,
  CpuIcon,
  PackageIcon,
  WebhookIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { isElectron } from "../../env";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { environmentIdsKey } from "../../state/environmentAtomList";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useLearning, useCanChangeLearning } from "../learning/useLearning";
import { requestConfirmDialog } from "../../confirmDialog";
import { RelativeTime } from "../RelativeTime";
import { scheduleLabel, taskToDraft } from "../settings/scheduledTasksSettings.logic";
import {
  ScheduledTaskEditorDialog,
  ScheduledTaskThreadLink,
  scheduledTaskCreatePermissionsAtom,
  scheduledTasksListAtom,
  WebhookDeliveriesDialog,
  WORKSPACE_MODE_LABELS,
} from "../settings/ScheduledTasksSettings";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

type Entry = {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
};

const LEARNING = "builtin:learning";
const RELEASE = "builtin:release";

/** "20:00" today, "Tomorrow 09:00", otherwise the day and month. */
function useWhenLabel() {
  const gt = useGT();
  const locale = useLocale();
  const now = new Date(`${useNowMinute()}Z`);
  return (iso: string) => {
    const date = new Date(iso);
    const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(
      date,
    );
    const day = (value: Date) =>
      new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const days = Math.round((day(date) - day(now)) / 86_400_000);
    if (days === 0) return time;
    if (days === 1) return gt`Tomorrow ${{ time }}`;
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(date);
  };
}

function ListRow({
  icon,
  title,
  subtitle,
  when,
  selected,
  dimmed = false,
  onSelect,
  control,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly subtitle: string;
  readonly when?: string | undefined;
  readonly selected: boolean;
  readonly dimmed?: boolean;
  readonly onSelect: () => void;
  readonly control: ReactNode;
}) {
  return (
    <li
      className={`flex items-center gap-3 rounded-lg pe-3 ${selected ? "bg-accent" : "hover:bg-accent/50"}`}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-start ${dimmed ? "text-muted-foreground" : ""}`}
      >
        <span aria-hidden className="text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-sm font-medium">
            {title}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
        </span>
        {when === undefined ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{when}</span>
        )}
      </button>
      {control}
    </li>
  );
}

function Detail({
  title,
  subtitle,
  children,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
}) {
  return (
    <aside className="min-h-0 w-full shrink-0 overflow-y-auto border-t bg-card p-5 lg:w-100 lg:border-s lg:border-t-0">
      <h2 dir="auto" className="text-lg font-semibold break-words">
        {title}
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
      {children}
    </aside>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-end font-medium">{value}</dd>
    </div>
  );
}

function TaskDetail({
  entry,
  summary,
  onEdit,
}: {
  readonly entry: Entry;
  readonly summary: string;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, task } = entry;
  const projects = useProjects();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const project = projects.find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === task.projectId,
  );
  const provider = providers?.find(
    (candidate) => candidate.instanceId === task.modelSelection.instanceId,
  );
  const model =
    provider?.models.find((candidate) => candidate.slug === task.modelSelection.model)?.name ??
    task.modelSelection.model;
  const status = reportedScheduledRunStatus(task);
  const statusLabel =
    status === "succeeded"
      ? gt`Finished`
      : status === "failed"
        ? gt`Failed`
        : status === "queued"
          ? gt`Queued`
          : gt`Running`;
  const isWebhook = task.schedule.type === "webhook";
  const operate = async (action: "run" | "delete") => {
    if (action === "delete") {
      const message = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
    }
    setBusy(true);
    await (action === "run" ? run : remove)({ environmentId, input: { id: task.id } });
    setBusy(false);
  };
  return (
    <Detail title={task.title} subtitle={summary}>
      <h3 className="mt-4 mb-2 text-sm font-semibold">
        <T>What the agent does</T>
      </h3>
      <p
        dir="auto"
        className="max-h-48 overflow-y-auto rounded-lg border bg-background p-3 text-sm break-words whitespace-pre-wrap"
      >
        {task.prompt}
      </p>
      <dl className="mt-4 border-b pb-3">
        <Fact label={gt`Project`} value={project?.title ?? "–"} />
        <Fact
          label={gt`Agent`}
          value={provider ? `${provider.displayName ?? provider.driver}, ${model}` : model}
        />
        <Fact
          label={gt`Runs in`}
          value={messages(WORKSPACE_MODE_LABELS[taskToDraft(task).workspaceMode])}
        />
        <Fact
          label={gt`Can change things`}
          value={
            task.runtimeMode === "full-access"
              ? gt`Yes, full access`
              : task.runtimeMode === "approval-required"
                ? gt`Asks first`
                : gt`Edits files`
          }
        />
      </dl>
      <h3 className="mt-4 mb-2 text-sm font-semibold">
        <T>Last run</T>
      </h3>
      {task.lastRunAt === null ? (
        <p className="text-sm text-muted-foreground">
          <T>It has not run yet.</T>
        </p>
      ) : (
        <div className="grid gap-1 text-sm">
          <div className="flex items-center gap-2">
            {status === "failed" ? (
              <CircleXIcon aria-hidden className="size-3.5 text-destructive-foreground" />
            ) : (
              <CircleCheckIcon
                aria-hidden
                className={`size-3.5 ${status === "succeeded" ? "text-success-foreground" : "text-muted-foreground"}`}
              />
            )}
            <span>
              <RelativeTime timestamp={task.lastRunAt} />
            </span>
            <span className="ms-auto text-muted-foreground">{statusLabel}</span>
          </div>
          {task.lastRunError ? (
            <p className="text-xs break-words text-destructive-foreground">{task.lastRunError}</p>
          ) : null}
          {task.threadId === null ? null : (
            <p className="text-xs">
              <ScheduledTaskThreadLink
                environmentId={environmentId}
                reference={{ threadId: task.threadId }}
              />
            </p>
          )}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">
        {isWebhook ? (
          <Button size="sm" variant="secondary" onClick={() => setDeliveriesOpen(true)}>
            <T>Deliveries</T>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !canOperate}
            onClick={() => void operate("run")}
          >
            <T>Run now</T>
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={!canOperate} onClick={onEdit}>
          <T>Edit</T>
        </Button>
        <Button
          size="sm"
          variant="destructive-outline"
          disabled={busy || !canOperate}
          onClick={() => void operate("delete")}
        >
          <T context="verb, delete the scheduled task">Delete</T>
        </Button>
      </div>
      {deliveriesOpen ? (
        <WebhookDeliveriesDialog
          environmentId={environmentId}
          task={task}
          onClose={() => setDeliveriesOpen(false)}
        />
      ) : null}
    </Detail>
  );
}

function TaskSwitch({ entry }: { readonly entry: Entry }) {
  const gt = useGT();
  const { environmentId, task } = entry;
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  return (
    <Switch
      checked={task.enabled}
      disabled={!canOperate}
      aria-label={gt`Enable ${{ title: task.title }}`}
      onCheckedChange={(enabled) => void toggle({ environmentId, input: { id: task.id, enabled } })}
    />
  );
}

export function SchedulesPage() {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const when = useWhenLabel();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const key = environmentIdsKey(connected.map((environment) => environment.environmentId));
  const queries = useAtomValue(scheduledTasksListAtom(key));
  const createPermissions = useAtomValue(scheduledTaskCreatePermissionsAtom(key));
  const entries: ReadonlyArray<Entry> = connected.flatMap((environment, index) => {
    const query = queries[index];
    const data = query === undefined ? null : AsyncResult.getOrElse(query, () => null);
    return (data?.tasks ?? []).map((task) => ({
      key: `${environment.environmentId}:${task.id}`,
      environmentId: environment.environmentId,
      task,
      timeZone: data?.timeZone,
    }));
  });
  const loading = connected.some((_, index) => queries[index]?._tag === "Initial");
  const creationEnvironmentId =
    connected.find(
      (environment, index) =>
        createPermissions[index] && environment.environmentId === primaryEnvironmentId,
    )?.environmentId ?? connected.find((_, index) => createPermissions[index])?.environmentId;

  const { environmentId: learningEnvironmentId, snapshot: learning } = useLearning();
  const serverEnvironmentId = primaryEnvironmentId ?? connected[0]?.environmentId ?? null;
  const [selected, setSelected] = useState<string | null>(null);
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
  } | null>(null);

  const summary = (entry: Entry) =>
    scheduleLabel(
      entry.task.schedule,
      timestampFormat,
      entry.timeZone,
      entry.task.nextRunAt,
      messages,
      locale,
    );
  const builtins = learning === null ? 1 : 2;
  const count = entries.length + builtins;
  const nextRun = entries
    .flatMap((entry) => (entry.task.enabled && entry.task.nextRunAt ? [entry.task.nextRunAt] : []))
    .toSorted((a, b) => Date.parse(a) - Date.parse(b))[0];
  const selectedKey = selected ?? entries[0]?.key ?? (learning ? LEARNING : RELEASE);
  const selectedEntry = entries.find((entry) => entry.key === selectedKey);

  return (
    <SidebarInset
      {...workspaceAreaProps("workspaces", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="text-base font-semibold">
          <T>Schedules</T>
        </h1>
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {loading
            ? null
            : nextRun === undefined
              ? gt`${{ count }} schedules`
              : gt`${{ count }} schedules, next one: ${{ time: when(nextRun) }}`}
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={creationEnvironmentId === undefined}
          onClick={() =>
            creationEnvironmentId !== undefined &&
            setEditor({ environmentId: creationEnvironmentId, task: null })
          }
        >
          <T>New schedule</T>
        </Button>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <ul className="grid gap-1">
            {entries.map((entry) => (
              <ListRow
                key={entry.key}
                icon={
                  entry.task.schedule.type === "webhook" ? <WebhookIcon /> : <CalendarClockIcon />
                }
                title={entry.task.title}
                subtitle={summary(entry)}
                when={
                  !entry.task.enabled
                    ? gt`Paused`
                    : entry.task.nextRunAt
                      ? when(entry.task.nextRunAt)
                      : undefined
                }
                dimmed={!entry.task.enabled}
                selected={entry.key === selectedKey}
                onSelect={() => setSelected(entry.key)}
                control={<TaskSwitch entry={entry} />}
              />
            ))}
            {learning === null || learningEnvironmentId === null ? null : (
              <LearningRow
                environmentId={learningEnvironmentId}
                enabled={learning.settings.enabled}
                time={learning.settings.reviewTime}
                selected={selectedKey === LEARNING}
                onSelect={() => setSelected(LEARNING)}
              />
            )}
            {serverEnvironmentId === null ? null : (
              <ReleaseRow
                environmentId={serverEnvironmentId}
                selected={selectedKey === RELEASE}
                onSelect={() => setSelected(RELEASE)}
              />
            )}
          </ul>
          {entries.length === 0 && !loading ? (
            <p className="px-3 pt-3 text-xs text-muted-foreground">
              <T>
                You have no schedules of your own yet. New schedule runs a prompt on a timetable, as
                a thread.
              </T>
            </p>
          ) : null}
          <h2 className="px-3 pt-6 pb-1 text-xs font-semibold text-muted-foreground">
            <T>Always on, not scheduled</T>
          </h2>
          <button
            type="button"
            onClick={() => void navigate({ to: "/memory" })}
            className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-start hover:bg-accent/50"
          >
            <CpuIcon aria-hidden className="size-4 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">
                <T>Memory check</T>
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                <T>Watches free memory all the time and asks before it closes anything</T>
              </span>
            </span>
            <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
          </button>
        </div>
        {selectedEntry ? (
          <TaskDetail
            key={selectedEntry.key}
            entry={selectedEntry}
            summary={summary(selectedEntry)}
            onEdit={() =>
              setEditor({
                environmentId: selectedEntry.environmentId,
                task: selectedEntry.task,
              })
            }
          />
        ) : selectedKey === LEARNING && learning !== null ? (
          <Detail
            title={gt`Learn from my chats`}
            subtitle={gt`Every day at ${{ time: learning.settings.reviewTime }}`}
          >
            <p className="mt-4 text-sm">
              <T>
                Reads what you wrote to your agents and suggests what to remember. Nothing is kept
                without your yes.
              </T>
            </p>
            <dl className="mt-4 border-b pb-3">
              <Fact
                label={gt`Last check`}
                value={
                  learning.lastReview ? <RelativeTime timestamp={learning.lastReview.at} /> : "–"
                }
              />
              <Fact label={gt`Waiting for you`} value={learning.proposals.length} />
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void navigate({ to: "/learning" })}
              >
                <T>Daily review</T>
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void navigate({ to: "/settings/learning" })}
              >
                <T>Learning settings</T>
              </Button>
            </div>
          </Detail>
        ) : (
          <Detail title={gt`Look for a new release`} subtitle={gt`Every 24 hours`}>
            <p className="mt-4 text-sm">
              <T>
                Looks at the releases of the app Eir is made from and tells you about a new one.
                Nothing is downloaded or installed.
              </T>
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void navigate({ to: "/settings/worktrees" })}
              >
                <T>Change the address</T>
              </Button>
            </div>
          </Detail>
        )}
      </div>
      {editor ? (
        // The editor offers the projects of every connected machine, as under "All projects".
        <SettingsScopeProvider search={{}} onChange={() => {}}>
          <ScheduledTaskEditorDialog
            key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
            initialEnvironmentId={editor.environmentId}
            finalFocus={undefined}
            task={editor.task}
            onClose={() => setEditor(null)}
          />
        </SettingsScopeProvider>
      ) : null}
    </SidebarInset>
  );
}

function LearningRow({
  environmentId,
  enabled,
  time,
  selected,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly time: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const canChange = useCanChangeLearning(environmentId);
  const configure = useAtomCommand(serverEnvironment.configureLearning);
  return (
    <ListRow
      icon={<BrainIcon />}
      title={gt`Learn from my chats`}
      subtitle={gt`Every day at ${{ time }}, asks before it keeps anything`}
      when={enabled ? time : gt`Paused`}
      dimmed={!enabled}
      selected={selected}
      onSelect={onSelect}
      control={
        <Switch
          checked={enabled}
          disabled={!canChange}
          aria-label={gt`Learn from my chats`}
          onCheckedChange={(next) => void configure({ environmentId, input: { enabled: next } })}
        />
      }
    />
  );
}

function ReleaseRow({
  environmentId,
  selected,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const repository = useEnvironmentSettings(
    environmentId,
    (settings) => settings.upstreamReleaseRepository,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const enabled = repository !== "";
  return (
    <ListRow
      icon={<PackageIcon />}
      title={gt`Look for a new release`}
      subtitle={gt`Every 24 hours`}
      when={enabled ? undefined : gt`Paused`}
      dimmed={!enabled}
      selected={selected}
      onSelect={onSelect}
      control={
        <Switch
          checked={enabled}
          disabled={!canSave}
          aria-label={gt`Look for a new release`}
          onCheckedChange={(next) =>
            updateSettings({
              upstreamReleaseRepository: next
                ? DEFAULT_UNIFIED_SETTINGS.upstreamReleaseRepository
                : "",
            })
          }
        />
      }
    />
  );
}
