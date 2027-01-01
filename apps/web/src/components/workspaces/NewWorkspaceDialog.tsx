import { knownRepositories, suggestRepositories } from "@t3tools/client-runtime/taskWorkspaces";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TaskWorkspace } from "@t3tools/contracts/taskWorkspaces";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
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
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

export function NewWorkspaceDialog({
  environmentId,
  workspaces,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaces: ReadonlyArray<TaskWorkspace>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const known = knownRepositories(
    useProjects().filter((project) => project.environmentId === environmentId),
  );
  const create = useAtomCommand(serverEnvironment.createTaskWorkspace, { reportFailure: false });
  const [title, setTitle] = useState("");
  const [addresses, setAddresses] = useState("");
  // What the user ticked or unticked; the rest follows the suggestion.
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const suggested = new Set(
    suggestRepositories({
      text: title,
      known,
      earlier: workspaces.map((workspace) => ({
        title: workspace.title,
        sources: workspace.repositories.map((repository) => repository.source),
      })),
    }).map((repository) => repository.source),
  );
  const chosen = (source: string) => choices.get(source) ?? suggested.has(source);
  const sources = [
    ...known.map(({ source }) => source).filter(chosen),
    ...addresses
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  ];

  const submit = async () => {
    setBusy(true);
    setFailure(null);
    const result = await create({
      environmentId,
      input: { title: title.trim(), repositories: sources.map((source) => ({ source })) },
    });
    setBusy(false);
    if (result._tag === "Failure") setFailure(formatEnvironmentQueryError(result.cause, m));
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New workspace</T>
          </DialogTitle>
          <DialogDescription>
            <T>A new folder with its own copy of each repository.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-4">
            <label className="grid gap-1.5 text-sm font-medium">
              <T>What is it for?</T>
              <Input
                autoFocus
                value={title}
                maxLength={200}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {known.length === 0 ? null : (
              <fieldset className="grid max-h-48 gap-2 overflow-y-auto">
                <legend className="mb-1.5 text-sm font-medium">
                  <T>Repositories</T>
                </legend>
                {known.map((repository) => (
                  <label key={repository.source} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={chosen(repository.source)}
                      onCheckedChange={(checked) =>
                        setChoices((current) =>
                          new Map(current).set(repository.source, checked === true),
                        )
                      }
                    />
                    <span className="truncate">{repository.name}</span>
                    {suggested.has(repository.source) ? (
                      <span className="text-xs text-muted-foreground">
                        <T>Suggested</T>
                      </span>
                    ) : null}
                  </label>
                ))}
              </fieldset>
            )}
            <label className="grid gap-1.5 text-sm font-medium">
              <T>Other addresses, one on each line</T>
              <Textarea
                rows={2}
                dir="ltr"
                spellCheck={false}
                value={addresses}
                onChange={(event) => setAddresses(event.target.value)}
              />
            </label>
            {failure === null ? null : (
              <p role="alert" className="text-sm text-destructive-foreground">
                {failure}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" onClick={onClose}>
            {gt`Cancel`}
          </Button>
          <Button disabled={busy || title.trim() === ""} onClick={() => void submit()}>
            <T>Create workspace</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
