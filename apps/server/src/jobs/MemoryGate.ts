import type { JobTaskId } from "@t3tools/contracts/jobs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as MemoryService from "../memory/MemoryService.ts";

/** Decides whether there is memory for another task. */
export class MemoryGate extends Context.Service<
  MemoryGate,
  {
    readonly canStart: (
      bytes: number,
    ) => Effect.Effect<{ readonly ok: boolean; readonly reason: string | null }>;
    /** Memory a task will still take. A later call for the task replaces the earlier one. */
    readonly reserve: (taskId: JobTaskId, bytes: number) => Effect.Effect<void>;
    readonly release: (taskId: JobTaskId) => Effect.Effect<void>;
    /** So low that a running task should pause. */
    readonly critical: Effect.Effect<boolean>;
  }
>()("t3/jobs/MemoryGate") {}

const make = Effect.gen(function* () {
  const memory = yield* MemoryService.MemoryService;
  return MemoryGate.of({
    canStart: memory.canStart,
    reserve: memory.reserve,
    release: memory.release,
    critical: memory
      .subscribeStatus()
      .pipe(Stream.runHead, Effect.map(Option.exists(({ level }) => level === "critical"))),
  });
});

export const layer = Layer.effect(MemoryGate, make);
