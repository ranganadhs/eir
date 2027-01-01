import * as NodeServices from "@effect/platform-node/NodeServices";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { TokenSavingSummaryInput } from "@t3tools/contracts/tokenSaving";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { claudeBashOutputHook } from "./claudeHook.ts";
import * as TokenSavingService from "./TokenSavingService.ts";

const layer = (cleanToolOutput: boolean) =>
  TokenSavingService.layer.pipe(
    Layer.provide(ServerSettings.layerTest({ cleanToolOutput })),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-token-saving-" })),
    Layer.provideMerge(NodeServices.layer),
  );

const LOG = [
  ...Array.from({ length: 400 }, () => "copied one more file into the build folder"),
  "error: the disk is full",
  "done",
].join("\n");
const window = (timeZone: string) =>
  ({
    sinceDay: "2031-03-01",
    untilDay: "2031-03-31",
    timeZone,
  }) as TokenSavingSummaryInput;

describe("TokenSavingService", () => {
  it.effect(
    "shortens for the agent, counts it per day and thread, and restores it for people",
    () =>
      Effect.gen(function* () {
        const service = yield* TokenSavingService.TokenSavingService;
        yield* TestClock.setTime(Date.UTC(2031, 2, 10, 23, 30));
        const shorten = (threadId: string) =>
          service.shorten({ threadId, source: "ci_logs", text: LOG });
        const shortened = (yield* shorten("one"))!;
        yield* shorten("one");
        yield* shorten("two");
        expect(shortened.length).toBeLessThan(LOG.length / 4);
        expect(shortened).toContain("error: the disk is full");

        const utc = yield* service.summary(window("UTC"));
        expect(utc.total.outputs).toBe(3);
        expect(utc.total.estimatedTokensBefore).toBeGreaterThan(utc.total.estimatedTokensAfter * 4);
        expect(utc.days.map(({ day, outputs }) => [day, outputs])).toEqual([["2031-03-10", 3]]);
        expect(utc.threads.map(({ threadId, outputs }) => [threadId, outputs])).toEqual([
          ["one", 2],
          ["two", 1],
        ]);
        // The same moment is already the next day further east.
        const east = yield* service.summary(window("Asia/Tokyo"));
        expect(east.days.map(({ day }) => day)).toEqual(["2031-03-11"]);

        const item = (type: string, output: unknown) =>
          ({ type, output }) as unknown as OrchestrationV2TurnItem;
        expect(yield* service.restore(item("command_execution", shortened))).toEqual({
          type: "command_execution",
          output: LOG,
        });
        const result = { content: [{ type: "text", text: JSON.stringify({ log: shortened }) }] };
        expect(yield* service.restore(item("dynamic_tool", result))).toEqual({
          type: "dynamic_tool",
          output: { content: [{ type: "text", text: JSON.stringify({ log: LOG }, null, 2) }] },
        });
      }).pipe(Effect.provide(layer(true))),
  );

  it.effect("leaves output alone when the user wants all of it, and when switched off", () =>
    Effect.gen(function* () {
      const input = { threadId: "one", source: "claude", text: LOG };
      yield* Effect.gen(function* () {
        const service = yield* TokenSavingService.TokenSavingService;
        yield* service.beginTurn({ threadId: "one", text: "Show me the full test output." });
        expect(yield* service.shorten(input)).toBeNull();
        yield* service.beginTurn({ threadId: "one", text: "Now fix it." });
        expect(yield* service.shorten(input)).not.toBeNull();
      }).pipe(Effect.provide(layer(true)));
      yield* Effect.gen(function* () {
        const service = yield* TokenSavingService.TokenSavingService;
        expect(yield* service.shorten(input)).toBeNull();
      }).pipe(Effect.provide(layer(false)));
    }),
  );

  it.effect("replaces only the text of a complete Bash result for Claude", () =>
    Effect.gen(function* () {
      const service = yield* TokenSavingService.TokenSavingService;
      const hook = claudeBashOutputHook(service, "one", Effect.runPromise);
      const run = (response: object, tool = "Bash") =>
        Effect.promise(() =>
          hook(
            {
              hook_event_name: "PostToolUse",
              tool_name: tool,
              tool_input: { command: "make" },
              tool_response: response,
            } as unknown as HookInput,
            undefined,
            { signal: new AbortController().signal },
          ),
        );
      const complete = { stdout: LOG, stderr: "warning: slow", interrupted: false, isImage: false };
      expect(yield* run(complete)).toEqual({
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          updatedToolOutput: {
            ...complete,
            stdout: expect.stringContaining("error: the disk is full"),
          },
        },
      });
      // Claude cut this one itself, and the other is not a command.
      expect(yield* run({ ...complete, persistedOutputPath: "/tmp/output.txt" })).toEqual({});
      expect(yield* run(complete, "Read")).toEqual({});
    }).pipe(Effect.provide(layer(true))),
  );
});
