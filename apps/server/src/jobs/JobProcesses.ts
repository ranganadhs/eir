import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ResourceTelemetryProcess } from "@t3tools/contracts/resourceTelemetry";
import * as AgentScope from "@t3tools/shared/AgentScope";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProcessDiagnostics from "../diagnostics/ProcessDiagnostics.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";

export interface AgentProcesses {
  readonly memoryBytes: number;
  /** Processor time of the commands under the agent, not of the agent itself. */
  readonly commandCpuMs: number;
}

/** The processes behind the agents' threads. */
export class JobProcesses extends Context.Service<
  JobProcesses,
  {
    /** Null where agents can't be told apart, such as on Linux or without the monitor. */
    readonly read: Effect.Effect<ReadonlyMap<ThreadId, AgentProcesses> | null>;
    /** Ends one command of an agent, and says whether it was found. The agent goes on. */
    readonly stopCommand: (input: {
      readonly threadId: ThreadId;
      readonly startedAt: number;
    }) => Effect.Effect<boolean>;
  }
>()("t3/jobs/JobProcesses") {}

type ProcessRow = Pick<
  ResourceTelemetryProcess,
  "identity" | "ppid" | "residentBytes" | "cpuTimeMs"
>;

const childrenByParent = (rows: ReadonlyArray<ProcessRow>) => Map.groupBy(rows, (row) => row.ppid);

/** A process and everything under it, parents first. */
function treeOf(root: ProcessRow, children: ReadonlyMap<number, ReadonlyArray<ProcessRow>>) {
  const tree = [root];
  for (const row of tree) tree.push(...(children.get(row.identity.pid) ?? []));
  return tree;
}

const INTERRUPT_WAIT = "5 seconds";
const STARTED_BEFORE_MS = 2_000;
const STARTED_AFTER_MS = 10_000;

/**
 * The processes of the command an agent started at a time, children first. The monitor knows only
 * names, never arguments, so time tells them apart: when more than one branch began then, none.
 */
export function commandProcesses(
  rows: ReadonlyArray<ProcessRow>,
  input: { readonly agentPid: number; readonly startedAt: number },
): ReadonlyArray<ProcessRow> {
  const root = rows.find(({ identity }) => identity.pid === input.agentPid);
  if (root === undefined) return [];
  const children = childrenByParent(rows);
  const beganWithIt = treeOf(root, children)
    .slice(1)
    .filter(
      ({ identity }) =>
        identity.startTimeMs >= input.startedAt - STARTED_BEFORE_MS &&
        identity.startTimeMs <= input.startedAt + STARTED_AFTER_MS,
    );
  const pids = new Set(beganWithIt.map(({ identity }) => identity.pid));
  const [branch, ...others] = beganWithIt.filter(({ ppid }) => !pids.has(ppid));
  return branch === undefined || others.length > 0 ? [] : treeOf(branch, children).toReversed();
}

const make = Effect.gen(function* () {
  const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
  const diagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
  const agentScope = yield* AgentScope.AgentScope;
  const rows = telemetry.refresh.pipe(
    Effect.map(({ processes }) => processes),
    Effect.option,
  );
  const agentPids = (threadId?: ThreadId) =>
    [...(agentScope.processes?.roots ?? [])].flatMap(([pid, agent]) =>
      agent.threadId === undefined || (threadId !== undefined && agent.threadId !== threadId)
        ? []
        : [{ pid, threadId: ThreadId.make(agent.threadId), registeredAt: agent.registeredAt }],
    );

  return JobProcesses.of({
    read: Effect.gen(function* () {
      if (agentScope.processes === undefined) return null;
      const current = yield* rows;
      if (Option.isNone(current)) return null;
      const children = childrenByParent(current.value);
      const byPid = new Map(current.value.map((row) => [row.identity.pid, row]));
      const usage = new Map<ThreadId, AgentProcesses>();
      for (const { pid, threadId, registeredAt } of agentPids()) {
        const root = byPid.get(pid);
        // A reused pid belongs to something that began after the agent did.
        if (root === undefined || root.identity.startTimeMs > registeredAt) continue;
        const before = usage.get(threadId) ?? { memoryBytes: 0, commandCpuMs: 0 };
        const tree = treeOf(root, children);
        usage.set(threadId, {
          memoryBytes: tree.reduce((sum, row) => sum + row.residentBytes, before.memoryBytes),
          commandCpuMs: tree
            .slice(1)
            .reduce((sum, row) => sum + row.cpuTimeMs, before.commandCpuMs),
        });
      }
      return usage;
    }).pipe(Effect.withSpan("JobProcesses.read")),
    stopCommand: Effect.fn("JobProcesses.stopCommand")(function* (input) {
      const current = yield* rows;
      if (Option.isNone(current)) return false;
      const found = agentPids(input.threadId).flatMap(({ pid }) =>
        commandProcesses(current.value, { agentPid: pid, startedAt: input.startedAt }),
      );
      if (found.length === 0) return false;
      // Each signal checks the pid and its start time again right before it is sent.
      const sent = yield* Effect.forEach(found, ({ identity }) =>
        diagnostics.signal({ ...identity, signal: "SIGINT" }),
      );
      if (!sent.some(({ signaled }) => signaled)) return false;
      yield* Effect.sleep(INTERRUPT_WAIT);
      const after = yield* rows;
      const left = found.filter(
        ({ identity }) =>
          Option.isSome(after) &&
          after.value.some(
            (row) =>
              row.identity.pid === identity.pid &&
              row.identity.startTimeMs === identity.startTimeMs,
          ),
      );
      yield* Effect.forEach(left, ({ identity }) =>
        diagnostics.signal({ ...identity, signal: "SIGKILL" }),
      );
      return true;
    }),
  });
});

export const layer = Layer.effect(JobProcesses, make);
