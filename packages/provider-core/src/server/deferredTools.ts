import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";

import { MCP_TOOL_EXPOSURE_HEADER } from "./mcpSession.ts";
import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/**
 * Whether an agent that cannot load tools on demand gets Eir's tools through `tool_call`. Only
 * where nothing asks for approval: there, one "always allow" would cover every tool behind it.
 */
export const defersT3Tools = (policy: Pick<ProviderAdapterRuntimePolicy, "runtimeMode">) =>
  policy.runtimeMode === "full-access";

/** Goes with `deferredTools` in the runtime instructions, which tell the agent how to reach the rest. */
export const DEFERRED_T3_TOOLS_HEADERS = { [MCP_TOOL_EXPOSURE_HEADER]: "deferred-proxy" } as const;

const PROXY_CALL =
  /^(?<prefix>(?:(?:mcp[-_]{1,2})?(?:t3[-_ ]?code|eir)(?:__|[-_.:/ ]))?)tool_call$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The tool behind a `tool_call`, named as if the agent had called it directly, so the chat shows
 * it the same way. Undefined for every other call and while the name is still streaming.
 */
export function unwrapT3ToolCall(
  toolName: string,
  input: unknown,
): { readonly toolName: string; readonly input: Record<string, unknown> } | undefined {
  const prefix = PROXY_CALL.exec(toolName)?.groups?.prefix;
  if (prefix === undefined || !isRecord(input) || typeof input.name !== "string") return undefined;
  const tool = resolveT3McpToolId(input.name.trim());
  if (tool === null) return undefined;
  return { toolName: `${prefix}${tool}`, input: isRecord(input.arguments) ? input.arguments : {} };
}
