import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";

export const MemoryLevel = Schema.Literals(["normal", "warning", "critical"]);
export type MemoryLevel = typeof MemoryLevel.Type;

export const MemoryStatus = Schema.Struct({
  level: MemoryLevel,
  /** When memory last left normal; null while normal. One notification per value. */
  episode: Schema.NullOr(NonNegativeInt),
});
export type MemoryStatus = typeof MemoryStatus.Type;

/** A process is only ever named by both: a pid alone is reused by the system. */
export const MemoryProcessRef = Schema.Struct({
  pid: PositiveInt,
  /** Seconds since the epoch. */
  startedAt: NonNegativeInt,
});
export type MemoryProcessRef = typeof MemoryProcessRef.Type;

export const MemoryProcess = Schema.Struct({
  ...MemoryProcessRef.fields,
  name: Schema.String,
  /** The working folder, when the system says. */
  folder: Schema.NullOr(Schema.String),
  reason: Schema.Literals(["parent-ended", "left-by-eir"]),
  idleSeconds: NonNegativeInt,
  bytes: NonNegativeInt,
  /** Asked to close and still running, so force may be offered. */
  asked: Schema.Boolean,
});
export type MemoryProcess = typeof MemoryProcess.Type;

export const MemoryGroup = Schema.Struct({
  kind: Schema.Literals(["app", "system", "eir", "agents", "old", "dev-servers", "other"]),
  /** Set for `app` and `other`. */
  name: Schema.NullOr(Schema.String),
  bytes: NonNegativeInt,
  processes: NonNegativeInt,
});
export type MemoryGroup = typeof MemoryGroup.Type;

export const MemorySnapshot = Schema.Struct({
  ...MemoryStatus.fields,
  totalBytes: NonNegativeInt,
  freeBytes: NonNegativeInt,
  /** Promised to tasks that are still starting. */
  reservedBytes: NonNegativeInt,
  /** False where processes cannot be read on this system. */
  supported: Schema.Boolean,
  groups: Schema.Array(MemoryGroup),
  stale: Schema.Array(MemoryProcess),
  /** Left behind like a stale process, but never called stale. */
  devServers: Schema.Array(MemoryProcess),
  scanError: Schema.NullOr(Schema.String),
});
export type MemorySnapshot = typeof MemorySnapshot.Type;

export const MemoryCloseInput = Schema.Struct({
  targets: Schema.Array(MemoryProcessRef),
  /** The second yes: end a process that stayed after being asked. */
  force: Schema.Boolean,
});
export type MemoryCloseInput = typeof MemoryCloseInput.Type;

export const MemoryCloseResult = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      ...MemoryProcessRef.fields,
      outcome: Schema.Literals(["closed", "running", "refused"]),
    }),
  ),
});
export type MemoryCloseResult = typeof MemoryCloseResult.Type;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  message: Schema.String,
}) {}
