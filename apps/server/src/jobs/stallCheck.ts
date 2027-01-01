import type { JobStallAction, JobStallCause, JobTaskCheck } from "@t3tools/contracts/jobs";

import { commandPurpose } from "./commandPurpose.ts";
import { type AgentStep, LOOP_REPEATS } from "./taskProgress.ts";

export interface StallEvidence {
  readonly silentMinutes: number;
  /** It gave a first sign since it was started. */
  readonly begun: boolean;
  /** The agent, or one it started, waits for an answer or a permission. */
  readonly asking: boolean;
  /** A usage limit stopped it; `until` when the provider said so. */
  readonly usageLimit: { readonly until: string | null } | null;
  /** Its process or session is gone while its turn is still open. */
  readonly processGone: boolean;
  readonly repeats: number;
  readonly repeatedLabel: string | null;
  /** The open step the silence is about, without what it left in the background. */
  readonly openStep: Pick<AgentStep, "kind" | "label" | "input"> | null;
  /** Work left running on purpose. `awaited` when the agent goes on once it ends. */
  readonly background: { readonly label: string; readonly awaited: boolean } | null;
  /** Its commands used the processor during the silence; null where that can't be read. */
  readonly busy: boolean | null;
  /** The workspace is still being prepared. */
  readonly preparing: boolean;
}

export interface StallFinding {
  readonly cause: JobStallCause;
  readonly subject: string | null;
  readonly finding: string;
}

export function classifyStall(evidence: StallEvidence): StallFinding {
  const { openStep, background, busy } = evidence;
  const silent = `nothing new for ${evidence.silentMinutes} minutes`;
  if (evidence.asking)
    return { cause: "question", subject: null, finding: "The agent waits for an answer." };
  if (evidence.usageLimit !== null) {
    const { until } = evidence.usageLimit;
    return {
      cause: "usage_limit",
      subject: null,
      finding: `The agent reached its usage limit${until === null ? "" : `, which resets at ${until}`}.`,
    };
  }
  if (evidence.processGone)
    return { cause: "dead_process", subject: null, finding: "The agent's process is gone." };
  const waits = (subject: string): StallFinding => ({
    cause: "waiting_command",
    subject,
    finding: `The agent waits for a command on purpose, ${silent}.`,
  });
  const unclear = (subject: string | null, what: string): StallFinding => ({
    cause: "unclear_command",
    subject,
    finding: `${what}, ${silent}. Eir can't tell whether it hangs.`,
  });
  if (evidence.repeats >= LOOP_REPEATS) {
    const { repeatedLabel } = evidence;
    // Asking for the same status again and again is how an agent waits.
    if (repeatedLabel !== null && commandPurpose(repeatedLabel) === "waits")
      return waits(repeatedLabel);
    if (background?.awaited === true) return waits(background.label);
    return {
      cause: "repeating_loop",
      subject: repeatedLabel,
      finding: `The agent repeated the same step ${evidence.repeats} times with the same result.`,
    };
  }
  if (evidence.preparing) return unclear(null, "The workspace is still being prepared");
  if (openStep !== null) {
    const purpose = openStep.kind === "command" ? commandPurpose(openStep.input) : "unclear";
    if (purpose === "waits") return waits(openStep.label);
    if (busy === true)
      return {
        cause: "slow_step",
        subject: openStep.label,
        finding: `The step still works, ${silent}.`,
      };
    return purpose === "works" && busy === false
      ? {
          cause: "hung_command",
          subject: openStep.label,
          finding: `The command is open but does nothing, ${silent}.`,
        }
      : unclear(openStep.label, "The step is still open");
  }
  if (background?.awaited === true) return waits(background.label);
  if (busy === true)
    return { cause: "slow_step", subject: null, finding: `The agent still works, ${silent}.` };
  if (background !== null)
    return unclear(background.label, "The agent runs no step, but left work in the background");
  if (!evidence.begun)
    return {
      cause: "no_start",
      subject: null,
      finding: `The agent was started but gave no sign yet, ${silent}.`,
    };
  return {
    cause: "lost_connection",
    subject: null,
    finding: `The agent runs no step and sends nothing, ${silent}.`,
  };
}

type Subject = Pick<StallFinding, "cause" | "subject">;

const FIXES: ReadonlySet<JobStallAction> = new Set([
  "stop_command",
  "nudge",
  "restart",
  "hand_over",
]);
const FAILED_FIXES_BEFORE_ASKING = 2;

/** Nothing about these shows a fault, so they are looked at this often and then shown to the user. */
const PATIENCE: Partial<Record<JobStallCause, number>> = {
  waiting_command: 5,
  unclear_command: 1,
};
/** Looks in a row, up to the last one, that found the same thing and left it alone. */
const looksInARow = (checks: ReadonlyArray<JobTaskCheck>, { cause, subject }: Subject) => {
  const other = checks.findLastIndex(
    (check) =>
      check.action !== "look_again" ||
      check.helped === true ||
      check.cause !== cause ||
      check.subject !== subject,
  );
  return checks.length - 1 - other;
};

/**
 * Fixes that did not get the task going. One that did still counts when the same thing is stuck
 * again: stopping the same command over and over helps nobody.
 */
export const failedFixes = (checks: ReadonlyArray<JobTaskCheck>, finding: Subject) =>
  checks.filter(
    ({ action, helped, cause, subject }) =>
      FIXES.has(action) &&
      (helped !== true ||
        (subject !== null && cause === finding.cause && subject === finding.subject)),
  );

export function nextStallAction(input: {
  readonly finding: Subject;
  /** Earlier checks since the task last started. */
  readonly checks: ReadonlyArray<JobTaskCheck>;
  /** The turn has ended, so a message or a stopped command changes nothing. */
  readonly ended: boolean;
  /** It goes on by itself when the limit resets. */
  readonly resumesItself: boolean;
  /** Another agent is ready to take it. */
  readonly otherAgent: boolean;
}): JobStallAction {
  const { cause } = input.finding;
  if (cause === "slow_step") return "look_again";
  if (cause === "question") return "pass_question";
  const patience = PATIENCE[cause];
  if (patience !== undefined)
    return looksInARow(input.checks, input.finding) < patience ? "look_again" : "ask_user";
  const failed = failedFixes(input.checks, input.finding);
  const handedOver = input.checks.some(({ action }) => action === "hand_over");
  if (cause === "usage_limit") {
    if (input.otherAgent && !handedOver) return "hand_over";
    return input.resumesItself ? "look_again" : "ask_user";
  }
  if (failed.length >= FAILED_FIXES_BEFORE_ASKING) return "ask_user";
  const again = failed.length > 0;
  if (again)
    return input.otherAgent && !handedOver && cause !== "hung_command" ? "hand_over" : "restart";
  if (input.ended || cause === "dead_process" || cause === "no_start") return "restart";
  return cause === "hung_command" ? "stop_command" : "nudge";
}

const NEEDS_OPEN_TURN: ReadonlySet<JobStallAction> = new Set([
  "look_again",
  "stop_command",
  "nudge",
]);

const NEVER_STOPPED: ReadonlySet<JobStallCause> = new Set([
  "slow_step",
  "waiting_command",
  "unclear_command",
]);

/**
 * Holds whoever decides to the rules: work that may be fine is never stopped, ended work never left
 * alone.
 */
export function allowedStallAction(input: {
  readonly cause: JobStallCause;
  readonly action: JobStallAction;
  readonly ended: boolean;
  readonly resumesItself: boolean;
  /** A restart would also end work it left running on purpose. */
  readonly background: boolean;
}): JobStallAction {
  const { cause, action } = input;
  const restarts = action === "restart" || action === "hand_over";
  if (NEVER_STOPPED.has(cause)) {
    return restarts || action === "stop_command" ? "look_again" : action;
  }
  if (restarts && input.background && !input.ended && cause !== "dead_process") return "ask_user";
  return input.ended && !input.resumesItself && NEEDS_OPEN_TURN.has(action) ? "restart" : action;
}

/** What the agent reads. English on purpose. */
export function stallMessage(action: JobStallAction, finding: StallFinding): string {
  const about = finding.subject === null ? "" : `\nStep: ${finding.subject}`;
  const next =
    action === "stop_command"
      ? "Eir stopped that command, nothing else. Find out why it hung and go on another way; don't run it again unchanged."
      : finding.cause === "repeating_loop"
        ? "Stop repeating it. Say what you know so far, then try a different approach."
        : action === "nudge"
          ? "Go on with the task. If something blocks you, say what it is."
          : "Go on from where the work stands now: look at the files and the history first, keep what is done, and don't start over.";
  return `Eir checked on this task: ${finding.finding}${about}\n\n${next}`;
}
