import { commandPurpose } from "./commandPurpose.ts";

/** A step of an agent, reported again each time it changes. */
export interface AgentStep {
  readonly id: string;
  /** Only a `command` has processes that can be stopped alone. */
  readonly kind: "command" | "tool" | "text";
  /** Short text for people, such as the command. */
  readonly label: string;
  readonly input: string;
  readonly output: string;
  readonly open: boolean;
  /** Left running on purpose while the agent goes on. */
  readonly background: boolean;
  readonly startedAt: number;
}

interface OpenStep {
  readonly kind: AgentStep["kind"];
  readonly id: string;
  readonly label: string;
  readonly startedAt: number;
  readonly input: string;
  readonly output: string;
  readonly background: boolean;
}

export interface TaskProgress {
  readonly lastProgressAt: number;
  /** Steps in a row that only repeated earlier ones. */
  readonly repeats: number;
  readonly repeatedLabel: string | null;
  /** What was done lately, to recognize it when it comes again. */
  readonly recent: ReadonlyArray<string>;
  readonly openTools: ReadonlyMap<string, OpenStep>;
  readonly texts: ReadonlyMap<string, number>;
}

/** From here on an agent's words between the steps no longer count as progress. */
export const LOOP_REPEATS = 3;
const REMEMBERED_STEPS = 40;
const COMPARED_CHARS = 2_000;

export const startProgress = (now: number): TaskProgress => ({
  lastProgressAt: now,
  repeats: 0,
  repeatedLabel: null,
  recent: [],
  openTools: new Map(),
  texts: new Map(),
});

// Durations, times and counters differ each time the same step runs.
const signatureOf = (step: AgentStep) =>
  `${step.input}\u0000${step.output.slice(-COMPARED_CHARS)}`.replace(/\d+/g, "#");

/** Only something new moves `lastProgressAt`: "still running" and a repeated step do not. */
export function noteStep(progress: TaskProgress, step: AgentStep, now: number): TaskProgress {
  if (step.kind === "text") {
    if (step.output.length <= (progress.texts.get(step.id) ?? 0)) return progress;
    return {
      ...progress,
      texts: new Map([...progress.texts, [step.id, step.output.length] as const].slice(-10)),
      lastProgressAt: progress.repeats >= LOOP_REPEATS ? progress.lastProgressAt : now,
    };
  }
  const known = progress.openTools.get(step.id);
  const openTools = new Map(progress.openTools);
  if (step.open) {
    openTools.set(step.id, {
      kind: step.kind,
      id: step.id,
      label: step.label,
      startedAt: step.startedAt,
      input: step.input,
      output: step.output,
      background: step.background,
    });
    const newOutput = step.output !== "" && step.output !== (known?.output ?? "");
    return {
      ...progress,
      openTools,
      // In a loop the repeated command prints again; its end tells whether it was new.
      lastProgressAt: newOutput && progress.repeats < LOOP_REPEATS ? now : progress.lastProgressAt,
    };
  }
  openTools.delete(step.id);
  const signature = signatureOf(step);
  if (progress.recent.includes(signature)) {
    return {
      ...progress,
      openTools,
      repeats: progress.repeats + 1,
      repeatedLabel: step.label,
    };
  }
  return {
    ...progress,
    openTools,
    repeats: 0,
    repeatedLabel: null,
    recent: [...progress.recent, signature].slice(-REMEMBERED_STEPS),
    lastProgressAt: now,
  };
}

const doubtOf = ({ kind, input }: OpenStep) => {
  if (kind !== "command") return 3;
  return { waits: 0, unclear: 1, works: 2 }[commandPurpose(input)];
};

/**
 * The open step a silence is about. When several are open, one that may rightly wait goes first, so
 * it protects the others.
 */
export const silentStep = (progress: TaskProgress): OpenStep | null =>
  [...progress.openTools.values()]
    .filter(({ background }) => !background)
    .toSorted(
      (left, right) => doubtOf(left) - doubtOf(right) || left.startedAt - right.startedAt,
    )[0] ?? null;

export const backgroundStep = (progress: TaskProgress): OpenStep | null =>
  [...progress.openTools.values()].find(({ background }) => background) ?? null;

/** The queue looks every few seconds, so a longer gap means the machine slept. */
const SLEEP_GAP_MS = 60_000;

/** Silence counts from here at the earliest: when the server started or the machine woke up. */
export const awakeSince = (input: {
  readonly previousLookAt: number | null;
  readonly awakeSince: number;
  readonly now: number;
}) =>
  input.previousLookAt === null || input.now - input.previousLookAt > SLEEP_GAP_MS
    ? input.now
    : input.awakeSince;
