import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { copilotShellOutputHook } from "./shellOutputHook.ts";

const marker = "\n<shellId: 3 completed with exit code 0>";
const input = (toolName: string, resultType: "success" | "failure") => ({
  sessionId: "session",
  timestamp: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
  workingDirectory: "/bakery",
  toolName,
  toolArgs: { command: "bake" },
  toolResult: { textResultForLlm: `many loaves${marker}`, resultType },
});

describe("copilotShellOutputHook", () => {
  const hook = copilotShellOutputHook(({ text, command }) =>
    Promise.resolve(`${command}: ${text.length}`),
  );

  it("shortens a finished shell command and keeps the exit code line last", async () => {
    expect(await hook(input("bash", "success"), { sessionId: "session" })).toEqual({
      modifiedResult: { textResultForLlm: `bake: 11${marker}`, resultType: "success" },
    });
  });

  it("leaves failures and other tools alone", async () => {
    expect(await hook(input("bash", "failure"), { sessionId: "session" })).toBeUndefined();
    expect(await hook(input("view", "success"), { sessionId: "session" })).toBeUndefined();
  });
});
