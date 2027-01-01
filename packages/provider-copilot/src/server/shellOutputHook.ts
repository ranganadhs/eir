import type { SessionHooks } from "@microsoft/copilot-sdk";

import { isShellTool, withoutShellMarkers } from "./toolItems.ts";

/**
 * Shortens what Copilot reads of a shell command's output. Copilot calls this only for tools that
 * succeeded and lets nothing replace a failure, so failures always arrive in full.
 */
export const copilotShellOutputHook =
  (
    shorten: (output: {
      readonly text: string;
      readonly command: string | undefined;
    }) => Promise<string | null>,
  ): NonNullable<SessionHooks["onPostToolUse"]> =>
  async ({ toolName, toolArgs, toolResult }) => {
    if (!isShellTool(toolName) || toolResult.resultType !== "success") return;
    const whole = toolResult.textResultForLlm;
    const output = withoutShellMarkers(whole);
    const command =
      typeof toolArgs === "object" && toolArgs !== null && "command" in toolArgs
        ? String(toolArgs.command)
        : undefined;
    const shortened = await shorten({ text: output, command });
    if (shortened === null) return;
    // Copilot's closing line, with the exit code, has to stay the last one.
    return {
      modifiedResult: {
        ...toolResult,
        textResultForLlm: shortened + whole.slice(output.length),
      },
    };
  };
