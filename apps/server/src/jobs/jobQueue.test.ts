import { JobTaskId } from "@t3tools/contracts/jobs";
import { assert, it } from "@effect/vitest";

import {
  chooseNext,
  leastImportant,
  type LineTask,
  lineOf,
  MAX_OVERTAKEN,
  openDependencies,
} from "./jobQueue.ts";

const task = (id: string, rest: Partial<LineTask> = {}): LineTask => ({
  id: JobTaskId.make(id),
  state: "queued",
  priority: "normal",
  weightBytes: 1,
  dependsOn: [],
  stateSince: "2026-03-01T00:00:00.000Z",
  position: 0,
  overtaken: 0,
  ...rest,
});

it("goes by priority, then by who came first", () => {
  const line = lineOf([
    task("late", { position: 3 }),
    task("low", { position: 1, priority: "low" }),
    task("early", { position: 2 }),
    task("high", { position: 4, priority: "high", state: "retrying" }),
    task("paused", { position: 0, state: "paused" }),
  ]);
  assert.deepStrictEqual(
    line.map(({ id }) => String(id)),
    ["high", "early", "late", "low"],
  );
});

it("waits for every dependency", () => {
  const [a, b] = [JobTaskId.make("a"), JobTaskId.make("b")];
  assert.deepStrictEqual(openDependencies(task("c", { dependsOn: [a, b] }), new Set([a])), [b]);
});

it("lets light tasks pass a heavy one only a few times", () => {
  const started: Array<string> = [];
  let overtaken = 0;
  const heavy = () => task("heavy", { weightBytes: 8, overtaken });
  // Each light task that ends frees room for the next one, but never enough for the heavy one.
  for (let index = 0; index < 10; index += 1) {
    const { start, passed } = chooseNext({
      ready: [heavy(), task(`light-${index}`)],
      fits: ({ weightBytes }) => weightBytes <= 2,
      othersRunning: true,
    });
    if (start === null) break;
    started.push(start.id);
    overtaken += passed.length;
  }
  assert.strictEqual(started.length, MAX_OVERTAKEN);
  // The memory saved up for it is then its own.
  const next = chooseNext({
    ready: [heavy(), task("light")],
    fits: () => true,
    othersRunning: false,
  });
  assert.strictEqual(next.start?.id, heavy().id);
});

it("starts nothing while memory says no", () => {
  const { start } = chooseNext({
    ready: [task("a"), task("b")],
    fits: () => false,
    othersRunning: false,
  });
  assert.isNull(start);
});

it("pauses the least important running task, never the only one", () => {
  const running = (id: string, priority: "high" | "low", startedAt: string) => ({
    id,
    state: "running" as const,
    priority,
    startedAt,
  });
  const only = running("high", "high", "2026-03-01T03:00:00.000Z");
  assert.isNull(leastImportant([only]));
  assert.strictEqual(
    leastImportant([
      only,
      running("first", "low", "2026-03-01T01:00:00.000Z"),
      running("last", "low", "2026-03-01T02:00:00.000Z"),
    ])?.id,
    "last",
  );
});
