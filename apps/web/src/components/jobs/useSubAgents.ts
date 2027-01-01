import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { deriveThreadSubagentsOverview } from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { useDescendantSubagentShells, useQuietThreadProjection } from "../../state/entities";
import { useOpenThreadFamily } from "../ThreadRouteView";

/** The agents a thread started, as the chat's subagent panel counts them. */
export function useSubAgents(ref: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  useOpenThreadFamily(ref, true);
  const projection = useQuietThreadProjection(ref)?.projection ?? null;
  const shells = useDescendantSubagentShells(ref);
  return deriveThreadSubagentsOverview({
    currentThreadId: ref.threadId,
    projection,
    shells,
    resolve: m,
  })
    .rows.filter((row) => row.depth === 0)
    .map((row) => ({
      ...row,
      title: formatSubagentDisplayTitle(
        row.childShell?.title ?? row.subagent?.title ?? gt`Subagent`,
      ),
      note: row.subagent?.progress ?? row.subagent?.result ?? null,
    }));
}

export type SubAgent = ReturnType<typeof useSubAgents>[number];
