// oxlint-disable effecttsgo/node-builtin-import -- Pi extensions run outside Effect; this runs a real script as Pi would.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { mcpExtensionScript } from "./mcpBridge.testkit.ts";

type ToolResultHook = (event: Record<string, unknown>) => Promise<unknown>;

let folder: string;
beforeAll(async () => {
  folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "eir-pi-"));
});
afterAll(() => NodeFSP.rm(folder, { recursive: true, force: true }));

async function loadHook(script: string): Promise<ToolResultHook> {
  const path = NodePath.join(folder, "eir");
  await NodeFSP.writeFile(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const handlers = new Map<string, ToolResultHook>();
  await mcpExtensionScript.runInNewContext({
    process: { env: { T3CODE_AGENT_COMMAND: path }, platform: "linux" },
    NodeChildProcess,
    pi: {
      on: (name: string, handler: ToolResultHook) => handlers.set(name, handler),
      registerCommand: () => {},
    },
  });
  return handlers.get("tool_result")!;
}

const event = (extra: object = {}) => ({
  toolName: "bash",
  input: { command: "bake" },
  isError: false,
  content: [{ type: "text", text: "loaf\n".repeat(2_000) }],
  ...extra,
});

describe.skipIf(NodePath.sep === "\\")("Pi tool output", () => {
  it("gives Pi the shorter output of a finished command only", async () => {
    const hook = await loadHook('[ "$1" = __clean-output ] && cat >/dev/null && printf short');
    expect(await hook(event())).toEqual({ content: [{ type: "text", text: "short" }] });
    for (const extra of [
      { isError: true },
      { toolName: "read" },
      { parentToolCallId: "script" },
      { content: [{ type: "text", text: "small" }] },
    ])
      expect(await hook(event(extra))).toBeUndefined();
  });

  it("keeps the original when Eir gives nothing or fails", async () => {
    expect(await (await loadHook("cat >/dev/null"))(event())).toBeUndefined();
    expect(await (await loadHook("printf half; exit 1"))(event())).toBeUndefined();
  });
});
