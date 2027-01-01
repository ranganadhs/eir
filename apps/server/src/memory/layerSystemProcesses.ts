import type { HostPressureLevel } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as MacProcesses from "./macProcesses.ts";
import { SystemProcesses, SystemProcessesError } from "./SystemProcesses.ts";

const LEVELS = {
  none: "normal",
  elevated: "warning",
  severe: "critical",
} as const satisfies Record<HostPressureLevel, string>;

/** Elsewhere only the level and the totals are known, and no process is ever listed or closed. */
const makeUnsupported = Effect.gen(function* () {
  const hostResources = yield* HostResources.HostResources;
  const unsupported = Effect.fail(
    new SystemProcessesError({ operation: "processes", cause: "unsupported system" }),
  );
  return SystemProcesses.of({
    supported: false,
    level: hostResources.readPressure.pipe(Effect.map((pressure) => LEVELS[pressure.memory])),
    memory: hostResources.read.pipe(
      Effect.map((host) => ({
        totalBytes: host.totalMemoryBytes,
        freeBytes: host.availableMemoryBytes,
      })),
    ),
    scan: unsupported,
    folders: Effect.fn("SystemProcesses.folders")(() => Effect.succeed(new Map())),
    startedAt: Effect.fn("SystemProcesses.startedAt")(() => unsupported),
    signal: Effect.fn("SystemProcesses.signal")(() => Effect.void),
  });
});

export const layer = Layer.effect(
  SystemProcesses,
  Effect.gen(function* () {
    return (yield* HostProcess.Platform) === "darwin"
      ? yield* MacProcesses.make()
      : yield* makeUnsupported;
  }),
);
