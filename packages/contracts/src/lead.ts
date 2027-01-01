import * as Schema from "effect/Schema";

import type { ModelSelection } from "./modelSelection.ts";
import type { ServerProvider } from "./server.ts";

/**
 * The lead, which the app calls the Chief, is one permanent thread. Its id starts with this, so a lead whose thread was deleted
 * gets a new one.
 */
export const LEAD_THREAD_ID = "eir-lead";

export const isLeadThreadId = (threadId: string) =>
  threadId === LEAD_THREAD_ID || threadId.startsWith(`${LEAD_THREAD_ID}-`);

/** The thread of a job task, whose agent leads it. A retry gets a new one. */
export const isTaskLeadThreadId = (threadId: string) =>
  /^job-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-\d+$/.test(threadId);

/** The model of the Chief, task leads and, through them, sub agents when none was chosen. */
export const AGENT_MODEL = "claude-sonnet-5-6";
/** Reads mail. */
export const TRIAGE_MODEL = "claude-haiku-5-5";

/** Claude's `model`, or null while Claude is not ready to answer. */
export function readyClaudeSelection(
  providers: ReadonlyArray<ServerProvider>,
  model: string,
): ModelSelection | null {
  const provider = providers.find(
    (entry) =>
      entry.driver === "claudeAgent" &&
      entry.enabled &&
      entry.installed &&
      entry.auth.status !== "unauthenticated" &&
      entry.availability !== "unavailable" &&
      entry.models.some(({ slug }) => slug === model),
  );
  return provider ? { instanceId: provider.instanceId, model } : null;
}

export const LeadPermission = Schema.Literals(["ask", "alone"]);
export type LeadPermission = typeof LeadPermission.Type;

/** Which waiting job the lead puts first. */
export const LeadJobOrder = Schema.Literals(["lead", "oldest", "newest"]);
export type LeadJobOrder = typeof LeadJobOrder.Type;

/**
 * A wake that carries words from outside: mail or a meeting. Its turn asks before it acts, and it
 * never joins a turn already running.
 */
export const isOutsideWake = (messageId: string) =>
  messageId.startsWith("lead-wake:mail:") || messageId.startsWith("lead-wake:meeting:");
