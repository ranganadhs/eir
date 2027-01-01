import { assert, it } from "@effect/vitest";

import { canMoveJobTask, JOB_TASK_MOVES, JobTaskState } from "./jobs.ts";

const states = JobTaskState.literals;
const cameFrom = (to: JobTaskState) => states.filter((from) => canMoveJobTask(from, to));

it("lets a task only make the listed moves", () => {
  // Each line is a promise of the app; a new move has to be added here on purpose.
  assert.deepStrictEqual(cameFrom("allocated"), ["queued", "retrying"]);
  assert.deepStrictEqual(cameFrom("running"), ["allocated", "waiting_for_user"]);
  assert.deepStrictEqual(cameFrom("checking"), ["running", "waiting_for_user"]);
  assert.deepStrictEqual(cameFrom("done"), ["checking"]);
  assert.deepStrictEqual(cameFrom("retrying"), ["checking", "failed", "cancelled"]);
  assert.deepStrictEqual(cameFrom("failed"), ["allocated", "running", "waiting_for_user"]);
  assert.deepStrictEqual(cameFrom("waiting_for_approval"), ["planned"]);
  assert.deepStrictEqual(cameFrom("planned"), []);
  assert.deepStrictEqual(JOB_TASK_MOVES.waiting_for_approval, ["queued", "cancelled"]);
  assert.deepStrictEqual(JOB_TASK_MOVES.done, []);
  // Whatever is not over can be cancelled.
  assert.deepStrictEqual(
    states.filter((from) => !canMoveJobTask(from, "cancelled")),
    ["done", "cancelled"],
  );
});
