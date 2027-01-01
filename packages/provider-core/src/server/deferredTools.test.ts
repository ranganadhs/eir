import { assert, describe, it } from "@effect/vitest";

import { unwrapT3ToolCall } from "./deferredTools.ts";

describe("unwrapT3ToolCall", () => {
  it("shows the tool behind tool_call and leaves every other call alone", () => {
    const call = { name: "html_render", arguments: { html: "<p>Hi</p>" } };
    for (const [proxy, tool] of [
      ["mcp__t3-code__tool_call", "mcp__t3-code__html_render"],
      ["t3-code_tool_call", "t3-code_html_render"],
      ["tool_call", "html_render"],
    ] as const)
      assert.deepEqual(unwrapT3ToolCall(proxy, call), {
        toolName: tool,
        input: { html: "<p>Hi</p>" },
      });
    assert.isUndefined(unwrapT3ToolCall("mcp__other__tool_call", call));
    assert.isUndefined(unwrapT3ToolCall("t3-code_html_render", call));
    assert.isUndefined(unwrapT3ToolCall("t3-code_tool_call", {}));
    assert.isUndefined(unwrapT3ToolCall("t3-code_tool_call", { name: "not_a_tool" }));
  });
});
