import type { MemoryLevel } from "@t3tools/contracts/memory";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ProcessRow } from "./rules.ts";

export class SystemProcessesError extends Schema.TaggedError<SystemProcessesError>()(
  "SystemProcessesError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not read this machine's processes (${this.operation}).`;
  }
}

export interface ProcessScan {
  readonly rows: ReadonlyArray<ProcessRow>;
  readonly ownUid: number;
  readonly selfPid: number;
  readonly servicePids: ReadonlySet<number>;
  readonly listeningPids: ReadonlySet<number>;
  readonly agentRootPids: ReadonlySet<number>;
}

/** What the watcher needs from the operating system. */
export class SystemProcesses extends Context.Service<
  SystemProcesses,
  {
    readonly supported: boolean;
    readonly level: Effect.Effect<MemoryLevel>;
    readonly memory: Effect.Effect<{ readonly totalBytes: number; readonly freeBytes: number }>;
    readonly scan: Effect.Effect<ProcessScan, SystemProcessesError>;
    readonly folders: (pids: ReadonlyArray<number>) => Effect.Effect<ReadonlyMap<number, string>>;
    /** Null once no process has this pid. */
    readonly startedAt: (pid: number) => Effect.Effect<number | null, SystemProcessesError>;
    readonly signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => Effect.Effect<void>;
  }
>()("t3/memory/SystemProcesses") {}
