import type { ServerProvider } from "@t3tools/contracts/server";

/** What an agent's row offers: its account, a sign-in, or a first setup. */
export type AgentState = "ready" | "attention" | "signedOut" | "notSetUp";

export function agentState(provider: ServerProvider | undefined, enabled: boolean): AgentState {
  if (provider === undefined || !enabled || !provider.installed) return "notSetUp";
  if (provider.auth.status === "unauthenticated") return "signedOut";
  return provider.status === "error" ? "attention" : "ready";
}

/** Share of the weekly limit used, ignoring windows that cover only some models. */
export function weekUsedPercent(provider: ServerProvider | undefined): number | null {
  const window = provider?.usageLimits?.windows.find(
    (entry) => entry.kind === "weekly" && entry.modelIds === undefined,
  );
  return window === undefined ? null : Math.round(window.usedPercent);
}
