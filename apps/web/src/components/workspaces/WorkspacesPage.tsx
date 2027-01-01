import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { removableWorkspaces, unsavedWork } from "@t3tools/client-runtime/taskWorkspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskWorkspace, TaskWorkspacesSnapshot } from "@t3tools/contracts/taskWorkspaces";
import { T, useGT, plural, part } from "gt-react";
import { BrushCleaningIcon, EllipsisIcon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { useCleanup } from "./CleanupDialog";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { UpstreamReleaseNotice } from "./UpstreamReleaseNotice";
import { folderSize } from "./workspaceSize";

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_7rem_5rem_6rem_2rem]";

function StatusDot({ workspace }: { readonly workspace: TaskWorkspace }) {
  const tone =
    workspace.status === "cloning"
      ? "bg-info"
      : workspace.status === "ready"
        ? workspace.settled
          ? "bg-muted-foreground"
          : "bg-success"
        : "bg-warning";
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${tone}`} />;
}

function Unsaved({ workspace }: { readonly workspace: TaskWorkspace }) {
  const gt = useGT();
  const work = unsavedWork(workspace);
  if (!("count" in work)) {
    return <span className="text-muted-foreground">{work.kind === "none" ? gt`None` : "–"}</span>;
  }
  return (
    <span className="text-warning-foreground">
      {work.kind === "files"
        ? gt`${plural(
            { count: work.count },
            {
              one: part`${{ count: work.count }} file`,
              other: part`${{ count: work.count }} files`,
            },
          )}`
        : gt`${plural(
            { count: work.count },
            {
              one: part`${{ count: work.count }} commit`,
              other: part`${{ count: work.count }} commits`,
            },
          )}`}
    </span>
  );
}

function Checkouts({ workspace }: { readonly workspace: TaskWorkspace }) {
  const gt = useGT();
  return (
    <ul className="min-w-0 font-mono text-xs text-muted-foreground">
      {workspace.repositories.map((repository) => (
        <li key={repository.name} className="truncate">
          {repository.name}
          {"  "}
          {repository.status === "failed" ? (
            <span className="text-warning-foreground">{gt`not cloned`}</span>
          ) : repository.status !== "ready" ? (
            <span className="text-info-foreground">{gt`cloning`}</span>
          ) : (
            (workspace.measurement?.checkouts.find((entry) => entry.name === repository.name)
              ?.branch ?? "")
          )}
        </li>
      ))}
    </ul>
  );
}

function Row({
  environmentId,
  workspace,
  onCleanUp,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspace: TaskWorkspace;
  readonly onCleanUp: () => void;
}) {
  const gt = useGT();
  const openThread = useNewThreadHandler();
  const retry = useAtomCommand(serverEnvironment.retryTaskWorkspace);
  const canRetry = useAtomValue(serverEnvironment.retryTaskWorkspace.permissionAtom(environmentId));
  const canCleanUp = useAtomValue(
    serverEnvironment.cleanUpTaskWorkspace.permissionAtom(environmentId),
  );
  const { projectId } = workspace;
  const open =
    projectId === null || workspace.status === "missing"
      ? null
      : () => void openThread(scopeProjectRef(environmentId, projectId));
  return (
    <li className={`${COLUMNS} border-b border-border/60 py-3`}>
      <div className="flex min-w-0 items-center gap-3">
        <StatusDot workspace={workspace} />
        <div className="min-w-0">
          <button
            type="button"
            className="block max-w-full truncate font-mono text-sm enabled:cursor-pointer enabled:hover:underline"
            disabled={open === null}
            onClick={() => open?.()}
          >
            {workspace.slug}
          </button>
          <p className="truncate text-xs text-muted-foreground">
            {workspace.settled ? gt`${{ title: workspace.title }}, settled` : workspace.title}
          </p>
          {workspace.status === "missing" ? (
            <p className="text-xs text-warning-foreground">
              <T>The folder is gone.</T>
            </p>
          ) : workspace.error === null ? null : (
            <p className="text-xs break-words text-warning-foreground">{workspace.error}</p>
          )}
        </div>
      </div>
      <div className="order-last col-span-2 min-w-0 ps-5 md:order-none md:col-span-1 md:ps-0">
        <Checkouts workspace={workspace} />
      </div>
      <div className="hidden text-xs md:block">
        <Unsaved workspace={workspace} />
      </div>
      <div className="hidden text-end text-xs font-semibold md:block">
        {folderSize(workspace.measurement?.bytes)}
      </div>
      <div className="hidden text-end text-xs text-muted-foreground md:block">
        {workspace.busy ? gt`Now` : <RelativeTime timestamp={workspace.lastUsedAt} />}
      </div>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Actions for ${{ name: workspace.slug }}`}
            />
          }
        >
          <EllipsisIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem disabled={open === null} onClick={() => open?.()}>
            <T context="open a workspace">Open</T>
          </MenuItem>
          {workspace.status === "failed" ? (
            <MenuItem
              disabled={!canRetry}
              onClick={() => void retry({ environmentId, input: { workspaceId: workspace.id } })}
            >
              <T>Try again</T>
            </MenuItem>
          ) : null}
          <MenuItem disabled={!canCleanUp || workspace.status === "cloning"} onClick={onCleanUp}>
            <T>Clean up</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}

function WorkspacesContent({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: TaskWorkspacesSnapshot;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [editingFolder, setEditingFolder] = useState(false);
  const [onlyRemovable, setOnlyRemovable] = useState(false);
  const cleanup = useCleanup(environmentId);
  const removable = removableWorkspaces(
    snapshot.workspaces,
    settings.unusedWorkspaceDays,
    Date.parse(`${useNowMinute()}Z`),
  );
  const freed = removable.reduce((sum, { measurement }) => sum + (measurement?.bytes ?? 0), 0);
  const shown = onlyRemovable && removable.length > 0 ? removable : snapshot.workspaces;

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-5 px-5 py-5">
      <UpstreamReleaseNotice environmentId={environmentId} />

      <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">
            <T>New workspaces are created in</T>
          </p>
          {editingFolder ? (
            <DraftInput
              autoFocus
              size="sm"
              dir="ltr"
              spellCheck={false}
              className="mt-1 max-w-md"
              aria-label={gt`Workspace folder`}
              value={settings.addProjectBaseDirectory}
              placeholder={snapshot.baseDirectory}
              onCommit={(next) => updateSettings({ addProjectBaseDirectory: next })}
            />
          ) : (
            <p dir="ltr" className="truncate font-mono text-sm">
              {settings.addProjectBaseDirectory || snapshot.baseDirectory}
            </p>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={!canSave}
          onClick={() => setEditingFolder((editing) => !editing)}
        >
          {editingFolder ? <T>Done</T> : <T>Change folder</T>}
        </Button>
      </section>

      {removable.length === 0 ? null : (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
          <BrushCleaningIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold">
              {gt`Workspaces that can be removed: ${{ count: removable.length }}`}
            </h2>
            <p className="text-xs text-muted-foreground">
              {gt`Their work is settled or unused, and nothing in them is unsaved. Removing them frees ${{ size: folderSize(freed) }} of disk space.`}
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => cleanup.ask(removable)}>
            <T>Review and remove</T>
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setOnlyRemovable((only) => !only)}>
            {onlyRemovable ? <T>Show all</T> : <T>Show them</T>}
          </Button>
        </section>
      )}

      {snapshot.workspaces.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderIcon />
            </EmptyMedia>
            <EmptyTitle>{gt`No workspaces yet`}</EmptyTitle>
            <EmptyDescription>
              {gt`Make one for a task, and it gets its own copy of the repositories.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div>
          <div
            className={`${COLUMNS} hidden border-b border-border/60 pb-2 text-xs font-medium text-muted-foreground md:grid`}
          >
            <span>
              <T>Workspace</T>
            </span>
            <span>
              <T>Repositories and branches</T>
            </span>
            <span>
              <T>Unsaved work</T>
            </span>
            <span className="text-end">
              <T>Size</T>
            </span>
            <span className="text-end">
              <T>Last used</T>
            </span>
            <span />
          </div>
          <ul>
            {shown.map((workspace) => (
              <Row
                key={workspace.id}
                environmentId={environmentId}
                workspace={workspace}
                onCleanUp={() => cleanup.ask([workspace])}
              />
            ))}
          </ul>
        </div>
      )}

      <p className="max-w-2xl text-xs text-muted-foreground">
        <T>
          A new workspace is a folder with a short name, a copy of each repository it needs and a
          new branch in each. Your own copies are never touched.
        </T>
      </p>

      {cleanup.dialog}
    </div>
  );
}

export function WorkspacesPage() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const { data, error } = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.taskWorkspacesLive({ environmentId, input: {} }),
  );
  const [creating, setCreating] = useState(false);
  const total = data?.workspaces.reduce(
    (sum, { measurement }) => sum + (measurement?.bytes ?? 0),
    0,
  );
  return (
    <SidebarInset
      {...workspaceAreaProps("workspaces", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="text-base font-semibold">
          <T>Workspaces</T>
        </h1>
        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {total === undefined
            ? null
            : gt`One folder for each job, ${{ size: folderSize(total) }} in total`}
        </p>
        {environmentId !== null && data !== null ? (
          <NewButton environmentId={environmentId} onClick={() => setCreating(true)} />
        ) : null}
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        {environmentId !== null && data !== null ? (
          <WorkspacesContent environmentId={environmentId} snapshot={data} />
        ) : error === null ? null : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{gt`Workspaces are not available`}</EmptyTitle>
              <EmptyDescription>{error}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
      {creating && environmentId !== null && data !== null ? (
        <NewWorkspaceDialog
          environmentId={environmentId}
          workspaces={data.workspaces}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </SidebarInset>
  );
}

function NewButton({
  environmentId,
  onClick,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClick: () => void;
}) {
  const canCreate = useAtomValue(
    serverEnvironment.createTaskWorkspace.permissionAtom(environmentId),
  );
  return (
    <Button size="sm" variant="secondary" disabled={!canCreate} onClick={onClick}>
      <T>New workspace</T>
    </Button>
  );
}
