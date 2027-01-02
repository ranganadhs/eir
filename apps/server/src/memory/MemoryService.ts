import {
  type MemoryCloseInput,
  type MemoryCloseResult,
  MemoryError,
  type MemoryProcess,
  type MemorySnapshot,
  type MemoryStatus,
} from "@t3tools/contracts/memory";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSettings from "../serverSettings.ts";
import {
  classify,
  type Classified,
  eirProcesses,
  type IdleEntry,
  INITIAL_LEVEL,
  type LevelState,
  nextIdle,
  nextLevel,
  processKey,
} from "./rules.ts";
import { SystemProcesses } from "./SystemProcesses.ts";

const GiB = 1024 ** 3;
const LEVEL_INTERVAL = "5 seconds";
const PAGE_INTERVAL = "5 seconds";
// The idle rule needs readings from before anyone asks.
const QUIET_SCAN_SECONDS = 10 * 60;
const BUSY_SCAN_SECONDS = 60;
const CLOSE_POLLS = 20;
const CLOSE_POLL_INTERVAL = "250 millis";

export class MemoryService extends Context.Service<
  MemoryService,
  {
    readonly snapshot: Effect.Effect<MemorySnapshot>;
    readonly subscribe: () => Stream.Stream<MemorySnapshot>;
    /** The level alone, which costs no process listing. */
    readonly subscribeStatus: () => Stream.Stream<MemoryStatus>;
    readonly close: (input: MemoryCloseInput) => Effect.Effect<MemoryCloseResult, MemoryError>;
    /** `alone` when no other task runs: waiting would free nothing, so only critical holds it. */
    readonly canStart: (
      expectedBytes: number,
      alone: boolean,
    ) => Effect.Effect<{ readonly ok: boolean; readonly reason: string | null }>;
    readonly reserve: (taskId: string, bytes: number) => Effect.Effect<void>;
    readonly release: (taskId: string) => Effect.Effect<void>;
  }
>()("t3/memory/MemoryService") {}

const gigabytes = (bytes: number) => `${(Math.max(0, bytes) / GiB).toFixed(1)} GB`;

export const make = Effect.gen(function* () {
  const system = yield* SystemProcesses;
  const settings = yield* ServerSettings.ServerSettingsService;
  const level = yield* SubscriptionRef.make<LevelState>(INITIAL_LEVEL);
  const reservations = new Map<string, number>();
  // Processes this server asked to close: only these may be forced.
  const asked = new Set<string>();
  const seenUnderEir = new Set<string>();
  let idle: ReadonlyMap<string, IdleEntry> = new Map();
  let scannedAt = Number.NEGATIVE_INFINITY;
  const mutex = yield* Semaphore.make(1);

  const nowSeconds = Clock.currentTimeMillis.pipe(Effect.map((millis) => millis / 1000));

  const sampleLevel = Effect.gen(function* () {
    const raw = yield* system.level;
    const now = yield* nowSeconds;
    return yield* SubscriptionRef.updateAndGet(level, (state) => nextLevel(state, raw, now));
  });

  const scanUnlocked = Effect.gen(function* () {
    const scan = yield* system.scan;
    const now = yield* nowSeconds;
    scannedAt = now;
    const current = new Set(scan.rows.map(processKey));
    for (const row of eirProcesses(scan.rows, scan.selfPid).started) {
      seenUnderEir.add(processKey(row));
    }
    for (const set of [seenUnderEir, asked]) {
      for (const key of set) if (!current.has(key)) set.delete(key);
    }
    const input = { ...scan, seenUnderEir, askedKeys: asked, now };
    const { trees } = classify({ ...input, idleSince: new Map() });
    idle = nextIdle(idle, trees, now);
    return classify({
      ...input,
      idleSince: new Map([...idle].map(([key, entry]) => [key, entry.idleSince])),
    });
  });
  const scan = mutex.withPermit(scanUnlocked);

  const listed = (
    processes: Classified["stale"],
    folders: ReadonlyMap<number, string>,
  ): ReadonlyArray<MemoryProcess> =>
    processes.map((process) => ({
      ...process,
      folder: folders.get(process.pid) ?? null,
      asked: asked.has(processKey(process)),
    }));

  const reservedBytes = () => [...reservations.values()].reduce((sum, bytes) => sum + bytes, 0);

  const snapshot: MemoryService["Service"]["snapshot"] = Effect.gen(function* () {
    const { level: current, episode } = yield* SubscriptionRef.get(level);
    const memory = yield* system.memory;
    const base = {
      level: current,
      episode,
      ...memory,
      reservedBytes: reservedBytes(),
      supported: system.supported,
      groups: [],
      stale: [],
      devServers: [],
      scanError: null,
    };
    if (!system.supported) return base;
    return yield* scan.pipe(
      Effect.flatMap((found) =>
        system.folders([...found.stale, ...found.devServers].map((process) => process.pid)).pipe(
          Effect.map((folders) => ({
            ...base,
            groups: found.groups,
            stale: listed(found.stale, folders),
            devServers: listed(found.devServers, folders),
          })),
        ),
      ),
      Effect.catch((error) => Effect.succeed({ ...base, scanError: error.message })),
    );
  });

  const subscribe: MemoryService["Service"]["subscribe"] = () =>
    Stream.fromEffectSchedule(snapshot, Schedule.spaced(PAGE_INTERVAL));

  const subscribeStatus: MemoryService["Service"]["subscribeStatus"] = () =>
    SubscriptionRef.changes(level).pipe(
      Stream.map(({ level: current, episode }) => ({ level: current, episode })),
      Stream.changesWith(
        (left, right) => left.level === right.level && left.episode === right.episode,
      ),
    );

  const close: MemoryService["Service"]["close"] = Effect.fn("MemoryService.close")(
    function* (input) {
      const asError = Effect.mapError(
        (error: Error) => new MemoryError({ message: error.message }),
      );
      const signalled = yield* mutex
        .withPermit(
          Effect.gen(function* () {
            const found = yield* scanUnlocked;
            const listedKeys = new Set([...found.stale, ...found.devServers].map(processKey));
            return yield* Effect.forEach(input.targets, (target) =>
              Effect.gen(function* () {
                const key = processKey(target);
                // A forced process may have woken up to handle the first signal, so idleness
                // is not asked again; protection always is.
                const allowed = input.force
                  ? asked.has(key) && !found.protectedKeys.has(key)
                  : listedKeys.has(key);
                if (!allowed || (yield* system.startedAt(target.pid)) !== target.startedAt) {
                  return { target, sent: false };
                }
                asked.add(key);
                yield* system.signal(target.pid, input.force ? "SIGKILL" : "SIGTERM");
                return { target, sent: true };
              }),
            );
          }),
        )
        .pipe(asError);

      const running = (target: { readonly pid: number; readonly startedAt: number }) =>
        system.startedAt(target.pid).pipe(
          Effect.map((startedAt) => startedAt === target.startedAt),
          asError,
        );
      let waiting = signalled.filter((entry) => entry.sent).map((entry) => entry.target);
      for (let poll = 0; poll < CLOSE_POLLS && waiting.length > 0; poll++) {
        yield* Effect.sleep(CLOSE_POLL_INTERVAL);
        waiting = yield* Effect.filter(waiting, running);
      }
      const still = new Set(waiting.map(processKey));
      return {
        results: signalled.map(({ target, sent }) => ({
          pid: target.pid,
          startedAt: target.startedAt,
          outcome: !sent
            ? ("refused" as const)
            : still.has(processKey(target))
              ? ("running" as const)
              : ("closed" as const),
        })),
      };
    },
  );

  const canStart: MemoryService["Service"]["canStart"] = Effect.fn("MemoryService.canStart")(
    function* (expectedBytes, alone) {
      const current = yield* sampleLevel;
      const short = (value: MemoryStatus["level"]) =>
        alone ? value === "critical" : value !== "normal";
      if (short(current.level) || short(current.raw)) {
        return { ok: false, reason: "This machine is low on memory." };
      }
      const config = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (alone || config?.memoryCheckBeforeTask !== true) return { ok: true, reason: null };
      const keepFree = (config?.memoryKeepFreeGb ?? 4) * GiB;
      const { freeBytes } = yield* system.memory;
      const available = freeBytes - reservedBytes() - keepFree;
      return expectedBytes <= available
        ? { ok: true, reason: null }
        : {
            ok: false,
            reason: `Needs ${gigabytes(expectedBytes)} and ${gigabytes(available)} can be used, keeping ${gigabytes(keepFree)} free for you.`,
          };
    },
  );

  // The level is one cheap read; processes are listed rarely unless something is going on.
  yield* Effect.gen(function* () {
    const current = yield* sampleLevel;
    const busy = current.level !== "normal" || reservations.size > 0;
    const now = yield* nowSeconds;
    if (system.supported && now - scannedAt >= (busy ? BUSY_SCAN_SECONDS : QUIET_SCAN_SECONDS)) {
      yield* scan.pipe(Effect.ignore({ log: true }));
    }
  }).pipe(Effect.repeat(Schedule.spaced(LEVEL_INTERVAL)), Effect.forkScoped);

  return MemoryService.of({
    snapshot,
    subscribe,
    subscribeStatus,
    close,
    canStart,
    reserve: Effect.fn("MemoryService.reserve")((taskId, bytes) =>
      Effect.sync(() => void reservations.set(taskId, bytes)),
    ),
    release: Effect.fn("MemoryService.release")((taskId) =>
      Effect.sync(() => void reservations.delete(taskId)),
    ),
  });
});

export const layer = Layer.effect(MemoryService, make);
