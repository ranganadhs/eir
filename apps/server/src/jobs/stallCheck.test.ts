import type { JobStallAction, JobStallCause, JobTaskCheck } from "@t3tools/contracts/jobs";
import { assert, it } from "@effect/vitest";

import { commandPurpose } from "./commandPurpose.ts";
import {
  allowedStallAction,
  classifyStall,
  nextStallAction,
  type StallEvidence,
} from "./stallCheck.ts";
import { type AgentStep, awakeSince, noteStep, silentStep, startProgress } from "./taskProgress.ts";

const quiet: StallEvidence = {
  silentMinutes: 10,
  begun: true,
  asking: false,
  usageLimit: null,
  processGone: false,
  repeats: 0,
  repeatedLabel: null,
  openStep: null,
  background: null,
  busy: false,
  preparing: false,
};
const command = (input: string) => ({ kind: "command" as const, label: input, input });
const openStep = command("vitest run");
const devServer = { label: "npm run dev", awaited: false };

it.each<[string, Partial<StallEvidence>, JobStallCause]>([
  ["a test run that does nothing", { openStep }, "hung_command"],
  ["a test run that works in silence", { openStep, busy: true }, "slow_step"],
  ["a test run nobody can measure", { openStep, busy: null }, "unclear_command"],
  ["a command that watches CI", { openStep: command("gh run watch 12") }, "waiting_command"],
  ["a command nobody knows", { openStep: command("./sync.sh") }, "unclear_command"],
  ["a tool that is no command", { openStep: { ...openStep, kind: "tool" } }, "unclear_command"],
  [
    "work in the background it waits for",
    { background: { ...devServer, awaited: true } },
    "waiting_command",
  ],
  ["silence next to a dev server", { background: devServer }, "unclear_command"],
  [
    "the same look at CI again and again",
    { repeats: 5, repeatedLabel: "gh pr checks 7" },
    "waiting_command",
  ],
  ["an agent that never began", { begun: false }, "no_start"],
  ["a permission, with its step open", { asking: true, openStep }, "question"],
  ["a usage limit", { usageLimit: { until: null } }, "usage_limit"],
  ["a process that is gone, with its step open", { processGone: true, openStep }, "dead_process"],
  ["the same step again and again", { repeats: 3, busy: true }, "repeating_loop"],
  ["no step and no word", {}, "lost_connection"],
])("names %s", (_name, evidence, cause) => {
  assert.strictEqual(classifyStall({ ...quiet, ...evidence }).cause, cause);
});

it.each([
  "gh run watch 12 --exit-status",
  "gh pr checks 7 --watch",
  "npm run dev",
  "pnpm --filter web dev",
  "/bin/zsh -lc 'yarn start'",
  "vite --port 4000",
  "tail -f server.log",
  "tail -n 50 -F server.log",
  "docker compose logs -f api",
  "sleep 900",
  "while ! curl -s localhost:4000; do sleep 5; done",
  "vitest --watch",
  "npm test && gh pr checks 7 --watch",
  "npm test &",
])("sees that `%s` waits on purpose", (input) => {
  assert.strictEqual(commandPurpose(input), "waits");
});

it.each([
  "npm test",
  "cd app && npm run test 2>&1 | tail -n 20",
  "npx tsc --noEmit",
  "/bin/zsh -lc 'pnpm run build && git status'",
  "vitest run src/watch.test.ts",
  "vitest run --watch=false",
  "npm ci",
])("knows that `%s` ends by itself", (input) => {
  assert.strictEqual(commandPurpose(input), "works");
});

it.each(["./deploy.sh", "npm test && ./deploy.sh", "docker build .", "ssh host uptime", ""])(
  "does not claim to know `%s`",
  (input) => {
    assert.strictEqual(commandPurpose(input), "unclear");
  },
);

const check = (
  action: JobStallAction,
  helped: boolean,
  cause: JobStallCause = "lost_connection",
  subject: string | null = null,
): JobTaskCheck => ({
  at: "2026-03-01T00:00:00.000Z",
  silentMinutes: 10,
  cause,
  subject,
  finding: "",
  action,
  decidedBy: "eir",
  helped,
});
const next = (
  cause: JobStallCause,
  checks: ReadonlyArray<JobTaskCheck> = [],
  rest: { ended?: boolean; resumesItself?: boolean; otherAgent?: boolean } = {},
) =>
  nextStallAction({
    finding: { cause, subject: cause === "hung_command" ? "run the tests" : null },
    checks,
    ended: false,
    resumesItself: false,
    otherAgent: false,
    ...rest,
  });

it("picks the smallest fix first and asks the user after two that failed", () => {
  const failed = [check("nudge", false), check("restart", false)];
  assert.deepStrictEqual(
    {
      slow: next("slow_step", failed),
      question: next("question"),
      hung: next("hung_command"),
      silent: next("lost_connection"),
      loop: next("repeating_loop"),
      dead: next("dead_process"),
      again: next("lost_connection", [check("nudge", false)]),
      againWithOther: next("lost_connection", [check("nudge", false)], { otherAgent: true }),
      twice: next("lost_connection", failed, { otherAgent: true }),
      helpedBefore: next("lost_connection", [check("nudge", true), check("restart", true)]),
      // Stopping it got the agent going, but it ran the same command into the same wall.
      sameCommand: next("hung_command", [
        check("stop_command", true, "hung_command", "run the tests"),
        check("restart", true, "hung_command", "run the tests"),
      ]),
      limit: next("usage_limit", [], { ended: true }),
      limitWithOther: next("usage_limit", [], { ended: true, otherAgent: true }),
      limitThatResumes: next("usage_limit", [], { ended: true, resumesItself: true }),
    },
    {
      slow: "look_again",
      question: "pass_question",
      hung: "stop_command",
      silent: "nudge",
      loop: "nudge",
      dead: "restart",
      again: "restart",
      againWithOther: "hand_over",
      twice: "ask_user",
      helpedBefore: "nudge",
      sameCommand: "ask_user",
      limit: "ask_user",
      limitWithOther: "hand_over",
      limitThatResumes: "look_again",
    },
  );
});

it("looks again at what may be fine, then asks, and never stops it", () => {
  const looks = (count: number, cause: JobStallCause, helped = false) =>
    Array.from({ length: count }, () => check("look_again", helped, cause));
  assert.deepStrictEqual(
    [
      next("unclear_command"),
      next("unclear_command", looks(1, "unclear_command")),
      next("waiting_command", looks(4, "waiting_command")),
      next("waiting_command", looks(5, "waiting_command")),
      // It said something in between.
      next("waiting_command", looks(5, "waiting_command", true)),
    ],
    ["look_again", "ask_user", "look_again", "ask_user", "look_again"],
  );
});

it("never lets anyone stop work that may be fine, or leave ended work alone", () => {
  const open = { ended: false, resumesItself: false, background: false };
  for (const action of ["stop_command", "restart", "hand_over"] as const) {
    for (const cause of ["slow_step", "waiting_command", "unclear_command"] as const) {
      assert.strictEqual(allowedStallAction({ cause, action, ...open }), "look_again");
    }
  }
  // A restart would end the dev server it left running.
  assert.strictEqual(
    allowedStallAction({ cause: "hung_command", action: "restart", ...open, background: true }),
    "ask_user",
  );
  assert.strictEqual(
    allowedStallAction({
      cause: "lost_connection",
      action: "look_again",
      ended: true,
      resumesItself: false,
      background: false,
    }),
    "restart",
  );
});

const step = (id: string, rest: Partial<AgentStep> = {}): AgentStep => ({
  id,
  kind: "tool",
  label: "run the tests",
  input: "run the tests",
  output: "",
  open: false,
  background: false,
  startedAt: 0,
  ...rest,
});

it("counts only what is new as progress", () => {
  let progress = noteStep(startProgress(0), step("1", { open: true }), 1);
  assert.strictEqual(progress.lastProgressAt, 0);
  progress = noteStep(progress, step("1", { open: true, output: "one" }), 2);
  assert.strictEqual(progress.lastProgressAt, 2);
  // Reported again, still running.
  progress = noteStep(progress, step("1", { open: true, output: "one" }), 3);
  assert.strictEqual(progress.lastProgressAt, 2);
  progress = noteStep(progress, step("1", { output: "failed in 12 ms" }), 4);
  assert.strictEqual(progress.lastProgressAt, 4);
  // The same step with the same result, which only took longer.
  for (const id of ["2", "3", "4"]) {
    progress = noteStep(progress, step(id, { output: `failed in ${id}0 ms` }), 5);
  }
  assert.strictEqual(progress.repeats, 3);
  // Talk between the repeated steps does not hide the loop.
  progress = noteStep(progress, step("text", { kind: "text", output: "Trying again" }), 6);
  assert.strictEqual(progress.lastProgressAt, 4);
  progress = noteStep(progress, step("5", { input: "fix it", output: "fixed" }), 7);
  assert.deepStrictEqual([progress.lastProgressAt, progress.repeats], [7, 0]);
});

it("takes the step that may wait before one that may hang, and none left in the background", () => {
  const open = (id: string, input: string, background = false) =>
    step(id, { kind: "command", input, open: true, background });
  const progress = [
    open("tests", "vitest run"),
    open("ci", "gh run watch"),
    open("server", "npm run dev", true),
  ].reduce((before, item) => noteStep(before, item, 1), startProgress(0));
  assert.strictEqual(silentStep(progress)?.id, "ci");
  assert.isNull(silentStep(noteStep(startProgress(0), open("server", "npm run dev", true), 1)));
});

it("does not count sleep as silence", () => {
  const looks = { awakeSince: 1_000, previousLookAt: 100_000 };
  assert.strictEqual(awakeSince({ ...looks, now: 105_000 }), 1_000);
  assert.strictEqual(awakeSince({ ...looks, now: 9_000_000 }), 9_000_000);
});
