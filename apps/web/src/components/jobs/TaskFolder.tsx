import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { shortFolder } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobTask } from "@t3tools/contracts/jobs";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { usePreferredEditor } from "../../editorPreferences";
import { useProject } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { Button } from "../ui/button";
import { formatGigabytes, useToastFailure } from "./jobsUi";

/** One repository and how many files in it changed, as it stands now. */
function Repository(props: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly cwd: string;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId: props.environmentId, input: { cwd: props.cwd } }),
  ).data;
  const count = status?.workingTree.fileCount ?? status?.workingTree.files.length ?? 0;
  return (
    <li className="flex gap-2 text-xs">
      <span className="min-w-0 flex-1 truncate">
        {props.name}
        {status?.refName ? (
          <span className="text-muted-foreground"> · {status.refName}</span>
        ) : null}
      </span>
      {status?.isRepo ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {count === 0
            ? gt`no change`
            : count === 1
              ? gt`1 file changed`
              : gt`${{ count }} files changed`}
        </span>
      ) : null}
    </li>
  );
}

/** The task's folder: its repositories, their changes and a way to open it. */
export function TaskFolder(props: {
  readonly environmentId: EnvironmentId;
  readonly task: JobTask;
}) {
  const gt = useGT();
  const { environmentId, task } = props;
  const workspaces = useEnvironmentQuery(
    task.workspaceId === null
      ? null
      : serverEnvironment.taskWorkspacesLive({ environmentId, input: {} }),
  ).data;
  const workspace = workspaces?.workspaces.find(({ id }) => id === task.workspaceId);
  const project = useProject(
    task.projectId === null ? null : scopeProjectRef(environmentId, task.projectId),
  );
  const folder = workspace?.path ?? task.workspacePath ?? project?.workspaceRoot ?? null;
  const editors = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.availableEditors,
  );
  const [preferred] = usePreferredEditor(editors ?? []);
  const editor = editors?.includes("file-manager") ? "file-manager" : preferred;
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const toastFailure = useToastFailure();
  if (folder === null) return <p className="text-xs text-muted-foreground">{gt`No folder yet.`}</p>;
  const repositories = workspace
    ? workspace.repositories.map(({ name, status }) => ({
        name,
        cwd: status === "ready" ? `${workspace.path}/${name}` : null,
      }))
    : [{ name: folder.slice(folder.lastIndexOf("/") + 1), cwd: folder }];
  const bytes = workspace?.measurement?.bytes;
  return (
    <>
      <ul className="flex flex-col gap-1">
        {repositories.map(({ name, cwd }) =>
          cwd === null ? (
            <li key={name} className="text-xs text-muted-foreground">
              {gt`${{ name }} is not cloned yet`}
            </li>
          ) : (
            <Repository key={name} environmentId={environmentId} name={name} cwd={cwd} />
          ),
        )}
      </ul>
      <p className="truncate text-xs text-muted-foreground">{shortFolder(folder)}</p>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {bytes == null ? null : <span>{formatGigabytes(bytes)} ·</span>}
        <Button
          size="xs"
          variant="secondary"
          disabled={!editor}
          onClick={async () => {
            if (!editor) return;
            const result = await openInEditor({ environmentId, input: { cwd: folder, editor } });
            if (result._tag === "Failure") toastFailure(gt`Couldn't open the folder`, result);
          }}
        >
          {gt`Open folder`}
        </Button>
      </div>
    </>
  );
}
