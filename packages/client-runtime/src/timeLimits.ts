import {
  AgentBrowserTabIdleTimeout,
  AgentIdleTimeout,
  SecretRequestTimeout,
  StuckRetryTimeout,
  type TimeLimit,
} from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-i18n";

export const TIME_LIMIT_LABELS: Record<TimeLimit, string | Msg> = {
  none: msg({ context: "no time limit" })`None`,
  min_2: msg("After 2 minutes"),
  min_10: msg("After 10 minutes"),
  min_15: msg("After 15 minutes"),
  min_30: msg("After 30 minutes"),
  hour_1: msg("After 1 hour"),
  hour_4: msg("After 4 hours"),
};

/** The settings that act after a wait, with the choices and wording every client shows. */
export const TIME_LIMIT_SETTINGS = {
  agentIdleTimeout: {
    title: msg("Close idle agents"),
    description: msg(
      "Stop an idle agent's process. The thread stays. Agents that cannot resume wait at least 30 minutes.",
    ),
    options: AgentIdleTimeout.literals,
  },
  stuckRetryTimeout: {
    title: msg("Stop a stuck retry"),
    description: msg("Stop a turn whose provider announced a retry and then stayed silent."),
    options: StuckRetryTimeout.literals,
  },
  secretRequestTimeout: {
    title: msg("End unanswered secret requests"),
    description: msg("Close a secret card nobody answers. A limit the agent sets still applies."),
    options: SecretRequestTimeout.literals,
  },
  agentBrowserTabIdleTimeout: {
    title: msg("Close idle agent tabs"),
    description: msg("Close browser tabs that agents opened and nobody is viewing."),
    options: AgentBrowserTabIdleTimeout.literals,
  },
} as const;

export type TimeLimitSettingKey = keyof typeof TIME_LIMIT_SETTINGS;
