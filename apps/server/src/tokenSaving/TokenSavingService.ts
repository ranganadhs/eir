import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TokenSavingError,
  type TokenSavingSummary,
  type TokenSavingSummaryInput,
  type TokenSavingTotals,
} from "@t3tools/contracts/tokenSaving";
import { UsageDay } from "@t3tools/contracts/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, selfInvocationArgs } from "@t3tools/shared/nodeRuntime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeUsageDayFormatter } from "../usage/usageAggregation.ts";
import { estimateTokens } from "./cleanOutput.ts";
import * as OutputStore from "./outputStore.ts";

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 400;
const MAX_THREADS = 50;

/** A user who asks for all of an output gets it, so nothing is shortened in that turn. */
const ASKS_FOR_FULL_OUTPUT =
  /\b(?:full|entire|whole|complete|raw|unshortened)\s+(?:\w+\s+){0,2}(?:outputs?|logs?|json|response|results?)\b|\b(?:outputs?|logs?|json)\s+in\s+full\b/i;
export const asksForFullOutput = (text: string) => ASKS_FOR_FULL_OUTPUT.test(text);

class OutputStoreError extends Schema.TaggedError<OutputStoreError>()("OutputStoreError", {
  step: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Token saving failed at ${this.step}.`;
  }
}

export interface ShortenInput {
  readonly threadId: string;
  /** Which path shortened it, such as "claude" or "ci_logs". */
  readonly source: string;
  readonly text: string;
  readonly command?: string | undefined;
}

export class TokenSavingService extends Context.Service<
  TokenSavingService,
  {
    /** What an agent should get instead of `text`, or null to give it `text` itself. */
    readonly shorten: (input: ShortenInput) => Effect.Effect<string | null>;
    /** The tool item as people should see it, with full outputs in place of shortened ones. */
    readonly restore: (item: OrchestrationV2TurnItem) => Effect.Effect<OrchestrationV2TurnItem>;
    readonly beginTurn: (input: {
      readonly threadId: string;
      readonly text: string;
    }) => Effect.Effect<void>;
    readonly removeThread: (threadId: string) => Effect.Effect<void>;
    readonly summary: (
      input: TokenSavingSummaryInput,
    ) => Effect.Effect<TokenSavingSummary, TokenSavingError>;
    /** `environment` plus what `eir clean` needs in an agent's shell. */
    readonly agentEnvironment: (environment: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  }
>()("t3/tokenSaving/TokenSavingService") {}

const quoteShell = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/** Agents call `eir clean`, and the app itself may not have installed an `eir` command. */
const writeAgentCommand = Effect.fn("TokenSavingService.writeAgentCommand")(function* (
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const windows = (yield* HostProcess.Platform) === "win32";
  const invocation = yield* resolveSelfInvocation();
  const command = [invocation.command, ...selfInvocationArgs(invocation, [])];
  const script = windows
    ? `@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n${command.map((part) => `"${part.replaceAll("%", "%%")}"`).join(" ")} %*\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${command.map(quoteShell).join(" ")} "$@"\n`;
  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  // An agent may start the old script right now, so it is replaced in one step.
  yield* fs.writeFileString(`${file}.part`, script);
  yield* fs.chmod(`${file}.part`, 0o755);
  yield* fs.rename(`${file}.part`, file);
});

const totalsOf = (savings: ReadonlyArray<OutputStore.Saving>): TokenSavingTotals => ({
  estimatedTokensBefore: savings.reduce((sum, { before }) => sum + estimateTokens(before), 0),
  estimatedTokensAfter: savings.reduce((sum, { after }) => sum + estimateTokens(after), 0),
  outputs: savings.length,
});
const savedBy = (totals: TokenSavingTotals) =>
  totals.estimatedTokensBefore - totals.estimatedTokensAfter;

const restoreValue = async (root: string, value: unknown, depth = 0): Promise<unknown> => {
  if (depth > 12) return value;
  if (typeof value === "string") {
    if (!value.includes("[Eir shortened this output")) return value;
    const restored = await OutputStore.restoreOutput(root, value);
    if (restored !== null) return restored;
    // Tools that answer with JSON carry the note inside one of its texts.
    if (!/^\s*[[{]/.test(value)) return value;
    try {
      return JSON.stringify(await restoreValue(root, JSON.parse(value), depth + 1), null, 2);
    } catch {
      return value;
    }
  }
  if (Array.isArray(value))
    return Promise.all(value.map((entry) => restoreValue(root, entry, depth + 1)));
  if (typeof value !== "object" || value === null) return value;
  const entries = await Promise.all(
    Object.entries(value).map(
      async ([key, entry]) => [key, await restoreValue(root, entry, depth + 1)] as const,
    ),
  );
  return Object.fromEntries(entries);
};

const holdsNote = (value: unknown) =>
  typeof value === "string"
    ? value.includes("[Eir shortened this output")
    : value !== undefined && JSON.stringify(value)?.includes("[Eir shortened this output");

const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const root = OutputStore.toolOutputRoot(config.attachmentsDir);
  const windows = (yield* HostProcess.Platform) === "win32";
  const commandFolder = path.join(config.stateDir, "agent-bin");
  const commandFile = path.join(commandFolder, windows ? "eir.cmd" : "eir");

  /** Saving tokens must never fail a tool call or a turn, so problems only reach the log. */
  const attempt = <A>(what: string, fallback: A, run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => new OutputStoreError({ step: what, cause }),
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(cause.message, { cause }).pipe(Effect.as(fallback)),
      ),
    );

  const startedAt = yield* Clock.currentTimeMillis;
  yield* attempt("removeOldSharedOutputs", undefined, () =>
    OutputStore.removeOldSharedOutputs(root, startedAt),
  );
  yield* writeAgentCommand(commandFile).pipe(
    Effect.catch((cause) => Effect.logWarning("Couldn't write the agents' eir command", { cause })),
  );
  const applySwitch = (on: boolean) =>
    attempt("switch", undefined, () => OutputStore.setCleaningEnabled(root, on));
  const changes = yield* settings.subscribeChanges;
  yield* settings.getSettings.pipe(
    // Unreadable settings must not shorten what the user may have switched off.
    Effect.match({ onFailure: () => false, onSuccess: ({ cleanToolOutput }) => cleanToolOutput }),
    Effect.flatMap(applySwitch),
  );
  yield* changes.pipe(
    Stream.map(({ cleanToolOutput }) => cleanToolOutput),
    Stream.changes,
    Stream.runForEach(applySwitch),
    Effect.forkScoped,
  );

  const summary = Effect.fn("TokenSavingService.summary")(function* (
    input: TokenSavingSummaryInput,
  ) {
    const since = Date.parse(`${input.sinceDay}T00:00:00Z`);
    const until = Date.parse(`${input.untilDay}T00:00:00Z`);
    const dayCount = (until - since) / DAY_MS + 1;
    if (!(dayCount >= 1 && dayCount <= MAX_WINDOW_DAYS))
      return yield* new TokenSavingError({ reason: "invalid-window" });
    const dayOf = yield* Effect.try({
      try: () => makeUsageDayFormatter(input.timeZone),
      catch: (cause) => new TokenSavingError({ reason: "invalid-window", cause }),
    });
    // Files are per UTC day; a local day reaches into the ones beside it.
    const files = Array.from({ length: dayCount + 2 }, (_, index) =>
      DateTime.formatIso(DateTime.makeUnsafe(since + (index - 1) * DAY_MS)).slice(0, 10),
    );
    const savings = yield* Effect.tryPromise({
      try: () => OutputStore.readSavings(root, files),
      catch: (cause) => new TokenSavingError({ reason: "read-failed", cause }),
    });
    const days = new Map<string, Array<OutputStore.Saving>>();
    const threads = new Map<string, Array<OutputStore.Saving>>();
    const inWindow = savings.filter((saving) => {
      const day = dayOf(saving.at);
      if (day === null || day < input.sinceDay || day > input.untilDay) return false;
      days.set(day, [...(days.get(day) ?? []), saving]);
      threads.set(saving.threadId, [...(threads.get(saving.threadId) ?? []), saving]);
      return true;
    });
    return {
      total: totalsOf(inWindow),
      days: [...days]
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([day, entries]) => ({ day: UsageDay.make(day), ...totalsOf(entries) })),
      threads: [...threads]
        .filter(([threadId]) => threadId !== OutputStore.SHARED_THREAD)
        .map(([threadId, entries]) => ({
          threadId: ThreadId.make(threadId),
          ...totalsOf(entries),
        }))
        .toSorted((a, b) => savedBy(b) - savedBy(a))
        .slice(0, MAX_THREADS),
    };
  });

  return TokenSavingService.of({
    shorten: Effect.fn("TokenSavingService.shorten")(function* (input: ShortenInput) {
      const now = yield* Clock.currentTimeMillis;
      return yield* attempt("shorten", null, () =>
        OutputStore.cleanForAgent({ ...input, root, now }),
      );
    }),
    restore: Effect.fn("TokenSavingService.restore")(function* (item: OrchestrationV2TurnItem) {
      if (
        (item.type !== "command_execution" && item.type !== "dynamic_tool") ||
        !holdsNote(item.output)
      )
        return item;
      const output = yield* attempt("restore", item.output, () => restoreValue(root, item.output));
      return { ...item, output } as typeof item;
    }),
    beginTurn: Effect.fn("TokenSavingService.beginTurn")(function* ({ threadId, text }) {
      yield* attempt("beginTurn", undefined, () =>
        OutputStore.setFullOutputWanted(root, threadId, asksForFullOutput(text)),
      );
    }),
    removeThread: Effect.fn("TokenSavingService.removeThread")(function* (threadId: string) {
      yield* attempt("removeThread", undefined, () =>
        OutputStore.removeThreadOutputs(root, threadId),
      );
    }),
    summary,
    agentEnvironment: (environment) => {
      const name = Object.keys(environment).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
      const current = environment[name];
      return {
        ...environment,
        [OutputStore.TOOL_OUTPUT_DIR_ENV]: root,
        [OutputStore.AGENT_COMMAND_ENV]: commandFile,
        // Last, so an `eir` the user installed wins.
        [name]: current ? `${current}${windows ? ";" : ":"}${commandFolder}` : commandFolder,
      };
    },
  });
});

export const layer = Layer.effect(TokenSavingService, make);
