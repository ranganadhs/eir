import type { HookCallback, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { TokenSavingService } from "./TokenSavingService.ts";

const BashCall = Schema.Struct({ command: Schema.String });
// Claude saved an output it cut itself, so `stdout` is not the full one and stays as it is.
const CompleteBashOutput = Schema.Struct({
  stdout: Schema.String,
  isImage: Schema.optional(Schema.Literal(false)),
  backgroundTaskId: Schema.optional(Schema.Undefined),
  persistedOutputPath: Schema.optional(Schema.Undefined),
  structuredContent: Schema.optional(Schema.Undefined),
});
const isBashCall = Schema.is(BashCall);
const isCompleteBashOutput = Schema.is(CompleteBashOutput);

/**
 * Shortens what Claude reads of a finished Bash command. Claude Code runs another event for a
 * failed command and lets no hook replace that output, so failures always arrive in full.
 */
export const claudeBashOutputHook =
  (
    tokenSaving: TokenSavingService["Service"],
    threadId: string,
    runPromise: <A>(effect: Effect.Effect<A>) => Promise<A>,
  ): HookCallback =>
  (input) => {
    if (
      input.hook_event_name !== "PostToolUse" ||
      input.tool_name !== "Bash" ||
      !isBashCall(input.tool_input) ||
      !isCompleteBashOutput(input.tool_response)
    )
      return Promise.resolve({});
    // The original object, because the schema's type leaves out Claude's other fields.
    const response: object = input.tool_response;
    return runPromise(
      tokenSaving
        .shorten({
          threadId,
          source: "claude",
          text: input.tool_response.stdout,
          command: input.tool_input.command,
        })
        .pipe(
          Effect.map((stdout): SyncHookJSONOutput =>
            stdout === null
              ? {}
              : {
                  hookSpecificOutput: {
                    hookEventName: "PostToolUse",
                    updatedToolOutput: { ...response, stdout },
                  },
                },
          ),
        ),
    );
  };
