import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { newMessageId } from "../../lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

/** Says something in a thread that already runs, with the agent it already has. */
export function useSendToThread() {
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  return async (shell: EnvironmentThreadShell, text: string): Promise<boolean> => {
    const sent = await startTurn({
      environmentId: shell.environmentId,
      input: {
        threadId: shell.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        modelSelection: shell.modelSelection,
        titleSeed: shell.title,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    return sent._tag === "Success";
  };
}
