import { CommandId, MessageId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AGENT_MODEL, isLeadThreadId, readyClaudeSelection } from "@t3tools/contracts/lead";
import type { JobStallCause } from "@t3tools/contracts/jobs";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { exhaustedUsageWindow, resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { AgentStep } from "./taskProgress.ts";

export class JobAgentError extends Schema.TaggedError<JobAgentError>()("JobAgentError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

export type JobAgentReport =
  | { readonly type: "working" }
  | { readonly type: "asking" }
  | { readonly type: "step"; readonly step: AgentStep };

export type JobAgentOutcome =
  | { readonly type: "finished" }
  /** Someone stopped its turn. */
  | { readonly type: "stopped" }
  | { readonly type: "missing" }
  /** `stall` when Eir may get it going again. */
  | { readonly type: "failed"; readonly reason: string; readonly stall: JobStallCause | null };

export interface JobAgentLook {
  readonly asking: boolean;
  /** Its turn is over. */
  readonly ended: boolean;
  readonly preparing: boolean;
  /** Its session is closed while its turn is still open. */
  readonly sessionGone: boolean;
  readonly usageLimit: { readonly until: string | null; readonly resumesItself: boolean } | null;
  /** Work it left running. `awaited` when it goes on once that ends. */
  readonly background: { readonly label: string; readonly awaited: boolean } | null;
}

/** Runs tasks as threads. A `key` names one request: sending it again changes nothing. */
export class JobAgents extends Context.Service<
  JobAgents,
  {
    readonly start: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
      readonly projectId: ProjectId | null;
      readonly workspacePath: string | null;
      readonly title: string;
      readonly text: string;
      readonly modelSelection: ModelSelection | null;
    }) => Effect.Effect<void, JobAgentError>;
    /** Sends to the thread's agent: into its running turn, or as a new one. */
    readonly send: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
      readonly text: string;
      readonly modelSelection: ModelSelection | null;
    }) => Effect.Effect<void, JobAgentError>;
    readonly exists: (threadId: ThreadId) => Effect.Effect<boolean, JobAgentError>;
    /** Reports what the agent does until its work is over, also the work it left running. */
    readonly follow: (
      threadId: ThreadId,
      report: (report: JobAgentReport) => Effect.Effect<void>,
    ) => Effect.Effect<JobAgentOutcome, JobAgentError>;
    /** Stops its turn and keeps the conversation. `gently` lets the current step end first. */
    readonly stop: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
      readonly gently: boolean;
      readonly reason: string;
      /** Ends the task for good, so its sub agents stop too. */
      readonly team?: boolean;
    }) => Effect.Effect<void, JobAgentError>;
    /** Ends a turn that no longer answers, also when its agent ignores `stop`. */
    readonly forceStop: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
    }) => Effect.Effect<void, JobAgentError>;
    readonly look: (threadId: ThreadId) => Effect.Effect<JobAgentLook, JobAgentError>;
    /** Stops the Chief, these task leads and their sub agents now. */
    readonly stopTeams: (input: {
      readonly key: string;
      readonly threadIds: ReadonlyArray<ThreadId>;
    }) => Effect.Effect<void, JobAgentError>;
    /** A sub agent's name and the threads above it, nearest first; no parents for other threads. */
    readonly subAgent: (
      threadId: ThreadId,
    ) => Effect.Effect<
      { readonly title: string; readonly parents: ReadonlyArray<ThreadId> },
      JobAgentError
    >;
    /** Has a delegated sub agent start over, with another agent when one is given. */
    readonly redirect: (input: {
      readonly key: string;
      readonly threadId: ThreadId;
      readonly text: string;
      readonly modelSelection: ModelSelection | null;
    }) => Effect.Effect<void, JobAgentError>;
    /** Another agent that could take the thread over now. */
    readonly otherAgent: (
      threadId: ThreadId,
    ) => Effect.Effect<ModelSelection | null, JobAgentError>;
  }
>()("t3/jobs/JobAgents") {}

/** The default model of the first agent that could answer now, when nothing was chosen. */
function firstReadySelection(providers: ReadonlyArray<ServerProvider>): ModelSelection | null {
  const provider = providers.find(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.auth.status !== "unauthenticated" &&
      isProviderAvailable(entry),
  );
  const model = provider?.models.find((entry) => entry.isDefault) ?? provider?.models[0];
  return provider && model ? { instanceId: provider.instanceId, model: model.slug } : null;
}

const OWN_MESSAGE = "job-message:";
const messageIdOf = (key: string) => MessageId.make(`${OWN_MESSAGE}${key}`);

const failed = (reason: string) => (cause: unknown) => new JobAgentError({ reason, cause });

const TOOL_TYPES = [
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;
const OPEN_ITEM = ["pending", "running", "waiting"] as const;
const isOpenItem = ({ status }: Pick<OrchestrationV2TurnItem, "status">) =>
  (OPEN_ITEM as ReadonlyArray<string>).includes(status);

const LABEL_CHARS = 300;

const runsInBackground = (item: OrchestrationV2TurnItem) =>
  item.type === "command_execution" && (item.monitor === true || item.completionWake !== undefined);

/** An item of the timeline as a step, or null when it shows no work of the agent. */
export function stepOf(item: OrchestrationV2TurnItem): AgentStep | null {
  const step = (label: string, input: unknown, output: unknown): AgentStep => ({
    id: item.id,
    kind: "tool",
    label: label.slice(0, LABEL_CHARS),
    input: typeof input === "string" ? input : (JSON.stringify(input) ?? ""),
    output: typeof output === "string" ? output : (JSON.stringify(output) ?? ""),
    open: isOpenItem(item),
    background: false,
    startedAt: DateTime.toEpochMillis(item.startedAt ?? item.updatedAt),
  });
  switch (item.type) {
    case "assistant_message":
    case "reasoning":
      return { ...step("", "", item.text), kind: "text" };
    case "command_execution":
      return {
        ...step(item.input, item.input, `${item.output ?? ""}${item.exitCode ?? ""}`),
        kind: "command",
        background: runsInBackground(item),
      };
    case "file_change":
      return step(
        item.fileName,
        [item.fileName, item.oldStr, item.newStr, item.changes],
        item.diffStr,
      );
    case "file_search":
      return step(item.pattern ?? "", item.pattern, item.results);
    case "web_search":
      return step(item.patterns?.join(", ") ?? "", item.patterns, item.results);
    case "dynamic_tool":
      return step(item.toolName ?? item.title ?? "", [item.toolName, item.input], item.output);
    case "subagent":
      return step(item.title ?? "subagent", item.prompt, item.result ?? item.progress);
    case "todo_list":
      return step("plan", item.steps, "");
    default:
      return null;
  }
}

export const ACTIVE_STATUS: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const asks = ({ pendingRuntimeRequest }: OrchestrationV2ThreadShell) =>
  pendingRuntimeRequest !== null && pendingRuntimeRequest.blocking !== false;
const resumesItself = ({ limitRecovery }: OrchestrationV2ThreadShell) =>
  limitRecovery?.autoResume === true;

// Each wait is bounded, so one that lost its event asks again.
const WAIT_SLICE_MS = 10 * 60_000;
const LIVE_OUTPUT_EVERY = "30 seconds";
const STOP_WAIT_MS = 15_000;
const QUIET_CHECK_EVERY = "1 minute";

interface SubAgent {
  readonly title: string;
  readonly lastAt: number;
  /** The task lead heard that it went quiet; anything new clears it. */
  readonly told: boolean;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const commandOutput = yield* CommandOutputHub.CommandOutputHub;
  const fileSystem = yield* FileSystem.FileSystem;

  const readShell = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
      Effect.mapError(failed("Couldn't read the task's thread.")),
    );
  const requireShell = (threadId: ThreadId) =>
    readShell(threadId).pipe(
      Effect.filterOrFail(
        (shell) => shell !== null,
        () => new JobAgentError({ reason: "The task's thread no longer exists." }),
      ),
    );

  const projectDefaults = Effect.fn("JobAgents.projectDefaults")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Couldn't read the task's project.")));
    if (Option.isNone(project)) {
      return yield* new JobAgentError({ reason: "The task's project no longer exists." });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Couldn't read the settings.")),
    );
    return resolveProjectSettings(current, projectId, project.value).settings;
  });

  const start: JobAgents["Service"]["start"] = Effect.fn("JobAgents.start")(function* (input) {
    const projectId =
      input.projectId ??
      (yield* folders.ensureScratchProject.pipe(
        Effect.mapError(failed("Couldn't make a scratch folder for the task.")),
      )).projectId;
    if (input.workspacePath !== null) {
      const present = yield* fileSystem
        .exists(input.workspacePath)
        .pipe(Effect.orElseSucceed(() => false));
      if (!present) {
        return yield* new JobAgentError({ reason: "The task's workspace folder does not exist." });
      }
    }
    const defaults = yield* projectDefaults(projectId);
    const available = yield* providers.getProviders;
    const modelSelection =
      input.modelSelection ??
      resolveNewThreadModelSelection({
        defaultSelection: defaults.defaultModelSelection,
        fallbackSelection: defaults.fallbackModelSelection,
        providers: available,
        settings: defaults,
        projectId,
        now: yield* Clock.currentTimeMillis,
      }).selection ??
      readyClaudeSelection(available, AGENT_MODEL) ??
      firstReadySelection(available);
    if (modelSelection === null) {
      return yield* new JobAgentError({
        reason: "The project has no default model. Choose one for the task.",
      });
    }
    yield* launches
      .launch({
        commandId: CommandId.make(input.key),
        threadId: input.threadId,
        projectId,
        title: input.title,
        titleRenamed: true,
        modelSelection,
        runtimeMode: defaults.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy:
          input.workspacePath === null
            ? { type: "root" }
            : { type: "existing_worktree", worktreePath: input.workspacePath },
        initialMessage: { messageId: messageIdOf(input.key), text: input.text, attachments: [] },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("Couldn't start the task's agent.")));
  });

  const send: JobAgents["Service"]["send"] = Effect.fn("JobAgents.send")(function* (input) {
    const shell = yield* requireShell(input.threadId);
    yield* threads
      .sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(input.key),
        threadId: input.threadId,
        messageId: messageIdOf(input.key),
        text: input.text,
        attachments: [],
        mode: "auto",
        ...(input.modelSelection === null ? {} : { modelSelection: input.modelSelection }),
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("Couldn't send to the task's agent.")));
  });

  /** Waits until the thread, with the work it left running, is over; null when it isn't yet. */
  const settledRun = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
    const waited = yield* threads
      .waitForThread({
        projectId: shell.projectId,
        threadId: shell.id,
        untilDelegatedWorkSettled: true,
        timeoutMs: WAIT_SLICE_MS,
      })
      .pipe(Effect.mapError(failed("Couldn't wait for the task's agent.")));
    return waited.timedOut ? null : { run: waited.resultRun ?? waited.run };
  });

  const outcomeOf = (
    shell: OrchestrationV2ThreadShell,
    status: OrchestrationV2ThreadShell["status"] | undefined,
  ): JobAgentOutcome => {
    if (status === "completed") return { type: "finished" };
    if (status !== "failed") return { type: "stopped" };
    return {
      type: "failed",
      reason: shell.lastError ?? "The agent failed.",
      stall:
        shell.lastErrorClass === "usage_limit"
          ? "usage_limit"
          : shell.lastErrorClass === "transport_error"
            ? "lost_connection"
            : null,
    };
  };

  const follow: JobAgents["Service"]["follow"] = Effect.fn("JobAgents.follow")(
    function* (threadId, report) {
      const signals = yield* Queue.sliding<void>(1);
      // Agents this one started work in threads of their own; what they do counts too.
      const watched = new Set<ThreadId>([threadId]);
      const openCommands = new Map<string, OrchestrationV2TurnItem>();
      const subAgents = new Map<ThreadId, SubAgent>();
      const tellLead = (key: string, text: string) =>
        send({ key, threadId, text, modelSelection: null }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Couldn't tell the task lead.", cause)),
        );
      const note = Effect.fnUntraced(function* (
        item: OrchestrationV2TurnItem,
        itemThread: ThreadId,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const active = subAgents.get(itemThread);
        if (active !== undefined) {
          subAgents.set(itemThread, { ...active, lastAt: now, told: false });
        }
        if (item.type === "subagent" && item.childThreadId !== null) {
          watched.add(item.childThreadId);
          if (!isOpenItem(item)) subAgents.delete(item.childThreadId);
          else if (!subAgents.has(item.childThreadId)) {
            const title = (item.title ?? item.prompt).slice(0, 80);
            subAgents.set(item.childThreadId, { title, lastAt: now, told: false });
          }
        }
        if (item.type === "command_execution") {
          if (isOpenItem(item)) openCommands.set(item.id, item);
          else openCommands.delete(item.id);
        }
        const step = stepOf(item);
        if (step !== null) yield* report({ type: "step", step });
      });
      yield* threads.streamReactorEvents("withTurnItems").pipe(
        Stream.filter((event) => watched.has(event.threadId)),
        Stream.runForEach((event) =>
          event.type === "turn-item.updated"
            ? note(event.payload, event.threadId)
            : Queue.offer(signals, undefined),
        ),
        // Without events nothing would end the wait below, so the follower ends and is started anew.
        Effect.andThen(Queue.shutdown(signals)),
        Effect.onError(() => Queue.shutdown(signals)),
        Effect.ignore,
        Effect.forkScoped,
      );
      const open = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: TOOL_TYPES,
          turnItemStatuses: OPEN_ITEM,
        })
        .pipe(Effect.mapError(failed("Couldn't read the task's thread.")));
      yield* Effect.forEach(open.turnItems, (item) => note(item, threadId), { discard: true });
      yield* Effect.gen(function* () {
        const { jobStallMinutes } = yield* settings.getSettings;
        if (jobStallMinutes === null) return;
        const now = yield* Clock.currentTimeMillis;
        for (const [childId, child] of subAgents) {
          if (child.told || now - child.lastAt < jobStallMinutes * 60_000) continue;
          subAgents.set(childId, { ...child, told: true });
          yield* tellLead(
            `quiet:${childId}:${child.lastAt}`,
            `Your sub agent "${child.title}" (thread ${childId}) has shown nothing new for ${jobStallMinutes} minutes. Check on it.`,
          );
        }
      }).pipe(Effect.ignore, Effect.delay(QUIET_CHECK_EVERY), Effect.forever, Effect.forkScoped);
      // A running command prints past the events.
      yield* Effect.suspend(() =>
        Effect.forEach([...openCommands.values()], (item) =>
          commandOutput.withLiveOutput(item).pipe(
            Effect.flatMap((live) => {
              const step = openCommands.has(item.id) ? stepOf(live) : null;
              return step === null
                ? Effect.void
                : report({ type: "step", step: { ...step, open: true } });
            }),
          ),
        ),
      ).pipe(Effect.delay(LIVE_OUTPUT_EVERY), Effect.forever, Effect.forkScoped);

      let reported: "working" | "asking" | null = null;
      while (true) {
        const shell = yield* readShell(threadId);
        if (shell === null) return { type: "missing" as const };
        const active = ACTIVE_STATUS.has(shell.status);
        const now = active && asks(shell) ? "asking" : "working";
        const over = !active && !(shell.status === "failed" && resumesItself(shell));
        if (now !== reported && !over) {
          reported = now;
          yield* report({ type: now });
        }
        const next = Queue.take(signals).pipe(Effect.as(null));
        // The turn can be over while work it started still runs, or before a restart continues it.
        const settled = yield* over ? Effect.raceFirst(settledRun(shell), next) : next;
        if (settled === null) continue;
        const latest = yield* readShell(threadId);
        if (latest === null) return { type: "missing" as const };
        if (settled.run?.status === "failed" && resumesItself(latest)) continue;
        const { runs } = yield* threads
          .getThreadRecords(threadId, ["runs"])
          .pipe(Effect.mapError(failed("Couldn't read the task's thread.")));
        const asked = Math.max(
          0,
          ...runs
            .filter(({ userMessageId }) => userMessageId.startsWith(OWN_MESSAGE))
            .map(({ ordinal }) => ordinal),
        );
        // Stopped before its turn began: the wait then answers with the turn before it.
        if (settled.run !== null && settled.run.ordinal < asked) {
          return { type: "stopped" as const };
        }
        return outcomeOf(latest, settled.run?.status);
      }
    },
    Effect.scoped,
    Effect.catchCause((cause) => Effect.fail(failed("Lost track of the task's agent.")(cause))),
  );

  /** Returns between two steps of the agent. Commands it left in the background don't count. */
  const betweenSteps = Effect.fn("JobAgents.betweenSteps")(function* (threadId: ThreadId) {
    const signals = yield* Queue.sliding<void>(1);
    yield* threads.streamReactorEvents("withTurnItems").pipe(
      Stream.filter((event) => event.threadId === threadId),
      Stream.runForEach(() => Queue.offer(signals, undefined)),
      Effect.ignore,
      Effect.forkScoped,
    );
    while (true) {
      const { turnItems } = yield* threads
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemTypes: TOOL_TYPES,
          turnItemStatuses: OPEN_ITEM,
        })
        .pipe(Effect.mapError(failed("Couldn't read the task's thread.")));
      if (turnItems.every(runsInBackground)) return;
      // Asks again by itself too: the event stream may have ended.
      yield* Queue.take(signals).pipe(Effect.timeoutOption("30 seconds"));
    }
  }, Effect.scoped);

  const stop: JobAgents["Service"]["stop"] = Effect.fn("JobAgents.stop")(function* (input) {
    if (input.gently) yield* betweenSteps(input.threadId);
    const shell = yield* readShell(input.threadId);
    if (shell === null) return;
    if (input.team === true) {
      return yield* threads
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(input.key),
          threadId: input.threadId,
          reason: input.reason,
        })
        .pipe(Effect.mapError(failed("Couldn't stop the task's agent.")), Effect.asVoid);
    }
    yield* threads
      .interruptThread({
        projectId: shell.projectId,
        threadId: input.threadId,
        commandId: CommandId.make(input.key),
        reason: input.reason,
      })
      .pipe(Effect.mapError(failed("Couldn't stop the task's agent.")));
  });

  const forceStop: JobAgents["Service"]["forceStop"] = Effect.fn("JobAgents.forceStop")(
    function* (input) {
      const shell = yield* requireShell(input.threadId);
      if (!ACTIVE_STATUS.has(shell.status)) return;
      yield* Effect.ignore(
        stop({ ...input, gently: false, reason: "Eir restarts the agent: it stopped answering" }),
      );
      const waited = yield* threads
        .waitForThread({
          projectId: shell.projectId,
          threadId: input.threadId,
          timeoutMs: STOP_WAIT_MS,
        })
        .pipe(Effect.mapError(failed("Couldn't stop the task's agent.")));
      if (!waited.timedOut) return;
      yield* threads
        .forceStopThread({ threadId: input.threadId })
        .pipe(Effect.mapError(failed("Couldn't stop the task's agent.")));
    },
  );

  const look: JobAgents["Service"]["look"] = Effect.fn("JobAgents.look")(function* (threadId) {
    const shell = yield* requireShell(threadId);
    const { subagents, providerSessions } = yield* threads
      .getThreadRecords(threadId, ["subagents", "providerSessions"], {
        subagentStatuses: ["pending", "running", "waiting"],
      })
      .pipe(Effect.mapError(failed("Couldn't read the task's thread.")));
    const children = yield* Effect.forEach(
      subagents.flatMap(({ childThreadId }) => (childThreadId === null ? [] : [childThreadId])),
      readShell,
    );
    const ended = !ACTIVE_STATUS.has(shell.status);
    const team = [shell, ...children].filter((candidate) => candidate !== null);
    const left = team
      .flatMap(({ pendingBackgroundTasks }) => pendingBackgroundTasks ?? [])
      .filter(({ kind }) => kind !== "subagent");
    const background = left.find(({ awaited }) => awaited === true) ?? left[0];
    return {
      asking: team.some(asks),
      ended,
      preparing: shell.status === "preparing",
      sessionGone:
        shell.status === "running" &&
        providerSessions.length > 0 &&
        providerSessions.every(({ status }) => status === "stopped" || status === "error"),
      usageLimit:
        ended && shell.lastErrorClass === "usage_limit"
          ? {
              until: shell.limitRecovery?.resetAt ?? shell.usageLimitResetAt ?? null,
              resumesItself: resumesItself(shell),
            }
          : null,
      background:
        background === undefined
          ? null
          : {
              label: (background.command ?? background.description ?? "").slice(0, LABEL_CHARS),
              awaited: ended || background.awaited === true,
            },
    };
  });

  const stopTeams: JobAgents["Service"]["stopTeams"] = Effect.fn("JobAgents.stopTeams")(
    function* ({ key, threadIds }) {
      const reason = "Everything was stopped.";
      const { threads: shells } = yield* threads.getShellSnapshot();
      const chief = shells.findLast((shell) => isLeadThreadId(shell.id));
      // A thread Stop also drops the reports its agents still owe it, so a waiting task lead is
      // not told that a sub agent cut short here had completed.
      yield* Effect.forEach(
        [...(chief === undefined ? [] : [chief.id]), ...threadIds],
        (threadId) =>
          threads.dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`${key}:${threadId}`),
            threadId,
            reason,
          }),
        { discard: true },
      );
    },
    Effect.mapError(failed("Couldn't stop every agent.")),
  );

  const otherAgent: JobAgents["Service"]["otherAgent"] = Effect.fn("JobAgents.otherAgent")(
    function* (threadId) {
      const shell = yield* requireShell(threadId);
      const defaults = yield* projectDefaults(shell.projectId);
      const available = yield* providers.getProviders;
      const now = yield* Clock.currentTimeMillis;
      const candidates = [defaults.fallbackModelSelection, defaults.defaultModelSelection];
      for (const selection of candidates) {
        if (!selection || selection.instanceId === shell.modelSelection.instanceId) continue;
        const provider = available.find(({ instanceId }) => instanceId === selection.instanceId);
        if (
          provider?.enabled === true &&
          provider.installed &&
          provider.auth.status !== "unauthenticated" &&
          isProviderAvailable(provider) &&
          exhaustedUsageWindow(provider, now, selection.model) === undefined &&
          (yield* threads.isProviderInstanceEnabledForProject({
            projectId: shell.projectId,
            instanceId: selection.instanceId,
          }))
        ) {
          return selection;
        }
      }
      return null;
    },
  );

  const subAgent: JobAgents["Service"]["subAgent"] = Effect.fn("JobAgents.subAgent")(
    function* (threadId) {
      const parents: Array<ThreadId> = [];
      let shell = yield* readShell(threadId);
      const title = shell?.title ?? "";
      while (shell?.lineage.relationshipToParent === "subagent" && !shell.lineage.sideChat) {
        const parent = shell.lineage.parentThreadId;
        if (parent === null || parent === threadId || parents.includes(parent)) break;
        parents.push(parent);
        shell = yield* readShell(parent);
      }
      return { title, parents };
    },
  );

  const redirect: JobAgents["Service"]["redirect"] = Effect.fn("JobAgents.redirect")(
    function* (input) {
      const shell = yield* requireShell(input.threadId);
      if (isProviderNativeSubagentThread(shell)) {
        return yield* new JobAgentError({
          reason: "This agent runs inside its task lead's own agent. Ask the task lead instead.",
        });
      }
      yield* threads
        .sendToThread({
          projectId: shell.projectId,
          commandId: CommandId.make(input.key),
          threadId: input.threadId,
          messageId: messageIdOf(input.key),
          text: input.text,
          attachments: [],
          mode: shell.status === "running" || shell.status === "waiting" ? "restart" : "auto",
          ...(input.modelSelection === null ? {} : { modelSelection: input.modelSelection }),
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(failed("Couldn't start the sub agent again.")));
    },
  );

  return JobAgents.of({
    start,
    send,
    subAgent,
    redirect,
    exists: Effect.fn("JobAgents.exists")((threadId) =>
      Effect.map(readShell(threadId), (shell) => shell !== null),
    ),
    follow,
    stop,
    forceStop,
    look,
    stopTeams,
    otherAgent,
  });
});

export const layer = Layer.effect(JobAgents, make);
