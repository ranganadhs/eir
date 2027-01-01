import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { PackageIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** A new release of the app this one came from. Its text is someone else's, so it stays text. */
export function UpstreamReleaseNotice({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const { data } = useEnvironmentQuery(
    serverEnvironment.upstreamReleaseLive({ environmentId, input: {} }),
  );
  const dismiss = useAtomCommand(serverEnvironment.dismissUpstreamRelease);
  const canDismiss = useAtomValue(
    serverEnvironment.dismissUpstreamRelease.permissionAtom(environmentId),
  );
  const [open, setOpen] = useState(false);
  const release = data?.release;
  if (!release) return null;
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <PackageIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">
            {gt`New release: ${{ version: release.tag }}`}
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            <T>Nothing was downloaded or installed.</T>
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setOpen((shown) => !shown)}>
          {open ? <T>Hide notes</T> : <T>Show notes</T>}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          render={<a href={release.url} target="_blank" rel="noreferrer" />}
        >
          <T>View on GitHub</T>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={!canDismiss}
          onClick={() => void dismiss({ environmentId, input: { tag: release.tag } })}
        >
          <T>Dismiss</T>
        </Button>
      </div>
      {open ? (
        <p className="mt-3 max-h-64 overflow-y-auto rounded-lg bg-muted p-3 text-xs break-words whitespace-pre-wrap">
          {release.notes || gt`This release has no notes.`}
        </p>
      ) : null}
    </section>
  );
}
