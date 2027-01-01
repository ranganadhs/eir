import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AGENT_MODEL,
  isLeadThreadId,
  LEAD_THREAD_ID,
  readyClaudeSelection,
} from "@t3tools/contracts/lead";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { useScratchProject } from "../../hooks/useScratchProject";
import { usePrimarySettings } from "../../hooks/useSettings";
import { newMessageId, randomUUID } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { primaryServerProvidersAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";

/** The Chief's thread, the newest one if an older Chief was deleted. */
export function useLeadShell(environmentId: EnvironmentId | null): EnvironmentThreadShell | null {
  const shells = useQuietThreadShells();
  return (
    shells.findLast((shell) => shell.environmentId === environmentId && isLeadThreadId(shell.id)) ??
    null
  );
}

/** The default model of the first agent that could answer now. */
function firstReadySelection(providers: ReadonlyArray<ServerProvider>): ModelSelection | null {
  const provider = providers.find(
    (entry) => entry.enabled && entry.installed && entry.auth.status !== "unauthenticated",
  );
  const model = provider?.models.find((entry) => entry.isDefault) ?? provider?.models[0];
  return provider && model ? { instanceId: provider.instanceId, model: model.slug } : null;
}

/** Says something to the lead, making its thread the first time. */
export function useTellLead(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const lead = useLeadShell(environmentId);
  const { openScratchProject } = useScratchProject();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const settings = usePrimarySettings();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const [chosen, setChosen] = useState<ModelSelection | null>(null);
  // A lead whose agent was removed or turned off moves to one that can answer.
  const kept = providers.some(
    (entry) => entry.enabled && entry.instanceId === lead?.modelSelection.instanceId,
  )
    ? lead?.modelSelection
    : undefined;
  const modelSelection =
    chosen ??
    kept ??
    settings.defaultModelSelection ??
    readyClaudeSelection(providers, AGENT_MODEL) ??
    firstReadySelection(providers) ??
    settings.textGenerationModelSelection;

  const tell = async (text: string): Promise<boolean> => {
    if (environmentId === null) return false;
    const createdAt = new Date().toISOString();
    const message = { messageId: newMessageId(), role: "user" as const, text, attachments: [] };
    const turn = {
      message,
      modelSelection,
      titleSeed: gt`Chief`,
      interactionMode: DEFAULT_INTERACTION_MODE,
      createdAt,
    };
    if (lead !== null) {
      const sent = await startTurn({
        environmentId,
        input: { ...turn, threadId: lead.id, runtimeMode: lead.runtimeMode },
      });
      return sent._tag === "Success";
    }
    const project = await openScratchProject(environmentId);
    if (project === null) return false;
    const create = (threadId: ThreadId) =>
      startTurn({
        environmentId,
        input: {
          ...turn,
          threadId,
          runtimeMode: "full-access",
          bootstrap: {
            createThread: {
              projectId: scopeProjectRef(environmentId, project.id).projectId,
              title: gt`Chief`,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: DEFAULT_INTERACTION_MODE,
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
        },
      });
    const made = await create(ThreadId.make(LEAD_THREAD_ID));
    if (made._tag === "Success") return true;
    // A deleted lead keeps its id, so the next one takes a new one.
    return (await create(ThreadId.make(`${LEAD_THREAD_ID}-${randomUUID()}`)))._tag === "Success";
  };

  return {
    lead,
    leadRef: lead === null ? null : scopeThreadRef(lead.environmentId, lead.id),
    modelSelection,
    setModelSelection: setChosen,
    tell,
  };
}
