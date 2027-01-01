import { describe, expect, it } from "vite-plus/test";

import { memoryTimeline, type TimelineTask } from "./memory.ts";

const task = (
  id: string,
  kind: TimelineTask["kind"],
  start: number,
  end: number | null,
  bytes = 2,
): TimelineTask => ({ id, title: id, bytes, kind, start, end });

describe("memoryTimeline", () => {
  const window = { from: 0, now: 100, to: 200 };

  it("stacks overlapping tasks and reuses the floor for later ones", () => {
    const blocks = memoryTimeline(
      [
        task("old", "done", 0, 40),
        task("run", "running", 20, null, 3),
        task("late", "done", 50, 90, 1),
        task("next", "waiting", 0, null, 4),
      ],
      window,
    );
    expect(blocks.map(({ id, base, left, right }) => [id, base, left, right])).toEqual([
      ["old", 0, 0, 40],
      ["run", 2, 20, 150],
      ["late", 0, 50, 90],
      ["next", 5, 100, 200],
    ]);
  });

  it("drops what ended before the window", () => {
    expect(memoryTimeline([task("gone", "done", 0, 5)], { from: 10, now: 100, to: 200 })).toEqual(
      [],
    );
  });
});
