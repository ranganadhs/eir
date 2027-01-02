// oxlint-disable-next-line effecttsgo/node-builtin-import -- The test owns the one real process it signals.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { MemoryLevel } from "@t3tools/contracts/memory";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MacProcesses from "./macProcesses.ts";
import * as MemoryService from "./MemoryService.ts";
import type { ProcessRow } from "./rules.ts";
import { SystemProcesses } from "./SystemProcesses.ts";

const GiB = 1024 ** 3;

function fakeMachine(settings: Parameters<typeof ServerSettings.layerTest>[0] = {}) {
  const state = {
    level: "normal" as MemoryLevel,
    freeBytes: 10 * GiB,
    rows: new Map<number, ProcessRow>(),
    signals: [] as Array<readonly [number, string]>,
    /** Pids that stay after being asked. */
    stubborn: new Set<number>(),
  };
  const add = (pid: number, startedAt = -86_400) =>
    state.rows.set(pid, {
      pid,
      ppid: 1,
      uid: 501,
      startedAt,
      bytes: GiB,
      cpuSeconds: 10,
      tty: null,
      executable: "/opt/homebrew/bin/node",
      command: "node worker.js",
    });
  const layer = Layer.succeed(
    SystemProcesses,
    SystemProcesses.of({
      supported: true,
      level: Effect.sync(() => state.level),
      memory: Effect.sync(() => ({ totalBytes: 16 * GiB, freeBytes: state.freeBytes })),
      scan: Effect.sync(() => ({
        rows: [...state.rows.values()],
        ownUid: 501,
        selfPid: 900,
        servicePids: new Set<number>(),
        listeningPids: new Set<number>(),
        agentRootPids: new Set<number>(),
      })),
      folders: () => Effect.succeed(new Map()),
      startedAt: (pid) => Effect.sync(() => state.rows.get(pid)?.startedAt ?? null),
      signal: (pid, signal) =>
        Effect.sync(() => {
          state.signals.push([pid, signal]);
          if (signal === "SIGKILL" || !state.stubborn.has(pid)) state.rows.delete(pid);
        }),
    }),
  );
  return {
    state,
    add,
    layer: MemoryService.layer.pipe(
      Layer.provide(Layer.merge(layer, ServerSettings.layerTest(settings))),
    ),
  };
}

// Closing polls for the exit on the test clock.
const closing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(effect);
    yield* TestClock.adjust("10 seconds");
    return yield* Fiber.join(fiber);
  });

it.effect("closes only the exact listed process, and forces only after it was asked", () => {
  const machine = fakeMachine();
  machine.add(10);
  machine.add(11);
  machine.state.stubborn.add(11);
  return Effect.gen(function* () {
    const memory = yield* MemoryService.MemoryService;
    yield* memory.snapshot;
    yield* TestClock.adjust("11 minutes");
    const { stale } = yield* memory.snapshot;
    assert.deepStrictEqual(stale.map((entry) => entry.pid).toSorted(), [10, 11]);

    const close = (pid: number, startedAt: number, force = false) =>
      closing(memory.close({ targets: [{ pid, startedAt }], force })).pipe(
        Effect.map((result) => result.results[0]?.outcome),
      );
    assert.strictEqual(yield* close(10, 5), "refused");
    assert.strictEqual(yield* close(11, -86_400, true), "refused");
    assert.deepStrictEqual(machine.state.signals, []);

    assert.strictEqual(yield* close(10, -86_400), "closed");
    assert.strictEqual(yield* close(11, -86_400), "running");
    assert.isTrue((yield* memory.snapshot).stale[0]?.asked);
    assert.strictEqual(yield* close(11, -86_400, true), "closed");
    assert.deepStrictEqual(machine.state.signals, [
      [10, "SIGTERM"],
      [11, "SIGTERM"],
      [11, "SIGKILL"],
    ]);
  }).pipe(Effect.provide(machine.layer));
});

it.effect("starts a task whatever it is expected to take, unless the machine is out", () => {
  const machine = fakeMachine();
  return Effect.gen(function* () {
    const memory = yield* MemoryService.MemoryService;
    assert.isTrue((yield* memory.canStart(64 * GiB, false)).ok);
    machine.state.level = "warning";
    assert.isFalse((yield* memory.canStart(0, false)).ok);
    // With no task running there is nothing to wait for, so only critical holds it.
    assert.isTrue((yield* memory.canStart(0, true)).ok);
    machine.state.level = "critical";
    assert.isFalse((yield* memory.canStart(0, true)).ok);
  }).pipe(Effect.provide(machine.layer));
});

it.effect("holds tasks back for promises and kept memory when the check is on", () => {
  const machine = fakeMachine({ memoryCheckBeforeTask: true });
  return Effect.gen(function* () {
    const memory = yield* MemoryService.MemoryService;
    // 10 GB free, 4 kept for the user by default.
    assert.isTrue((yield* memory.canStart(6 * GiB, false)).ok);
    yield* memory.reserve("a", 2 * GiB);
    assert.isFalse((yield* memory.canStart(6 * GiB, false)).ok);
    yield* memory.release("a");
    assert.isTrue((yield* memory.canStart(6 * GiB, false)).ok);
    // A task on its own has nothing to wait for.
    yield* memory.reserve("a", 2 * GiB);
    assert.isTrue((yield* memory.canStart(64 * GiB, true)).ok);
    machine.state.level = "warning";
    assert.isFalse((yield* memory.canStart(0, false)).ok);
  }).pipe(Effect.provide(machine.layer));
});

// The one test that signals a real process: a child it starts itself.
// oxlint-disable-next-line t3code/no-global-process-runtime -- Decides at load time whether to run.
it.live.skipIf(process.platform !== "darwin")(
  "reads a child's pid and start time and ends it",
  () =>
    Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          NodeChildProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
            stdio: "ignore",
          }),
        ),
        (spawned) => Effect.sync(() => void spawned.kill("SIGKILL")),
      );
      const exited = new Promise<string | null>((resolve) =>
        child.once("exit", (_code, signal) => resolve(signal)),
      );
      const system = yield* MacProcesses.makeCommands();
      const pid = child.pid!;
      const found = (yield* system.list).find((entry) => entry.pid === pid);
      assert.strictEqual(found?.ppid, process.pid);
      assert.strictEqual(yield* system.startedAt(pid), found?.startedAt);
      yield* system.signal(pid, "SIGTERM");
      assert.strictEqual(yield* Effect.promise(() => exited), "SIGTERM");
      assert.strictEqual(yield* system.startedAt(pid), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);
