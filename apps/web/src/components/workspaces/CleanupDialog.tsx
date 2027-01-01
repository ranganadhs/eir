import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskWorkspace, TaskWorkspaceCleanupPlan } from "@t3tools/contracts/taskWorkspaces";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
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
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { folderSize } from "./workspaceSize";

interface Checked {
  readonly workspace: TaskWorkspace;
  readonly plan: TaskWorkspaceCleanupPlan | null;
  readonly failure: string | null;
}

function Listed({
  label,
  items,
}: {
  readonly label: string;
  readonly items: ReadonlyArray<string>;
}) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <ul className="font-mono text-xs break-all">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** Removing workspaces: shows exactly what would be deleted and waits for a yes. */
export function useCleanup(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const prepare = useAtomCommand(serverEnvironment.prepareTaskWorkspaceCleanup, {
    reportFailure: false,
  });
  const cleanUp = useAtomCommand(serverEnvironment.cleanUpTaskWorkspace, { reportFailure: false });
  const [workspaces, setWorkspaces] = useState<ReadonlyArray<TaskWorkspace>>([]);
  const [checked, setChecked] = useState<ReadonlyArray<Checked> | null>(null);
  const [removing, setRemoving] = useState(false);
  // Answers for a dialog that was closed or reopened meanwhile are dropped.
  const round = useRef(0);

  const close = () => {
    round.current++;
    setWorkspaces([]);
  };
  const ask = async (asked: ReadonlyArray<TaskWorkspace>) => {
    const mine = ++round.current;
    setWorkspaces(asked);
    setChecked(null);
    setRemoving(false);
    const next: Array<Checked> = [];
    for (const workspace of asked) {
      const result = await prepare({ environmentId, input: { workspaceId: workspace.id } });
      next.push(
        result._tag === "Failure"
          ? { workspace, plan: null, failure: formatEnvironmentQueryError(result.cause, m) }
          : { workspace, plan: result.value, failure: null },
      );
    }
    if (round.current === mine) setChecked(next);
  };

  const removable =
    checked !== null &&
    checked.every(({ plan, failure }) => failure === null && plan?.blockers.length === 0);

  const remove = async () => {
    if (checked === null) return;
    setRemoving(true);
    const failed: Array<Checked> = [];
    for (const entry of checked) {
      if (entry.plan === null) continue;
      const result = await cleanUp({
        environmentId,
        input: { workspaceId: entry.workspace.id, entries: entry.plan.entries },
      });
      if (result._tag === "Failure") {
        failed.push({ ...entry, failure: formatEnvironmentQueryError(result.cause, m) });
      }
    }
    setRemoving(false);
    if (failed.length === 0) close();
    else setChecked(failed);
  };

  const dialog =
    workspaces.length === 0 ? null : (
      <AlertDialog open onOpenChange={(open) => (open ? undefined : close())}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {workspaces.length === 1
                ? gt`Remove ${{ name: workspaces[0]!.slug }}?`
                : gt`Remove ${{ count: workspaces.length }} workspaces?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>These folders are deleted for good, with everything listed here.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid max-h-[50vh] gap-4 overflow-y-auto px-6 pb-4">
            {checked === null ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner />
                <T>Looking for unsaved work</T>
              </p>
            ) : (
              checked.map(({ workspace, plan, failure }) => (
                <section key={workspace.id} className="grid gap-2 rounded-lg border p-3">
                  <p className="font-mono text-xs break-all">
                    {plan?.path ?? workspace.path}
                    {plan === null ? null : ` · ${folderSize(plan.bytes)}`}
                  </p>
                  {plan === null ? null : (
                    <>
                      <Listed label={gt`Files and folders`} items={plan.entries} />
                      <Listed
                        label={gt`Ignored by Git, so they exist only here`}
                        items={plan.ignored}
                      />
                    </>
                  )}
                  {[...(plan?.blockers ?? []), ...(failure === null ? [] : [failure])].map(
                    (reason) => (
                      <p key={reason} className="text-sm text-warning-foreground">
                        {reason}
                      </p>
                    ),
                  )}
                </section>
              ))
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!removable || removing}
              onClick={() => void remove()}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    );

  return { ask: (asked: ReadonlyArray<TaskWorkspace>) => void ask(asked), dialog };
}
