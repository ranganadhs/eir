import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type TaskWorkspace, TaskWorkspaceId } from "@t3tools/contracts/taskWorkspaces";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { JobsSnapshot, JobTask, JobTaskInput } from "@t3tools/contracts/jobs";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as MeetingService from "../meetings/MeetingService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskWorkspaceService from "../taskWorkspaces/TaskWorkspaceService.ts";
import * as JobAgents from "./JobAgents.ts";
import * as JobProcesses from "./JobProcesses.ts";
import * as JobService from "./JobService.ts";
import * as MemoryGate from "./MemoryGate.ts";

const GiB = 1024 ** 3;

interface FakeThread {
  readonly outcome: Deferred.Deferred<JobAgents.JobAgentOutcome>;
  readonly report: (report: JobAgents.JobAgentReport) => Effect.Effect<void>;
}

/** Agents, memory and processes that do what a test says. They outlive a restart, like threads. */
const world = Effect.gen(function* () {
  const state = {
    freeBytes: 100 * GiB,
    critical: false,
    leftoversClosed: 0,
    keys: new Set<string>(),
    threads: new Set<ThreadId>(),
    texts: [] as Array<string>,
    stopped: [] as Array<string>,
    halted: [] as Array<ReadonlyArray<ThreadId>>,
    redirected: [] as Array<string>,
    usage: new Map<ThreadId, JobProcesses.AgentProcesses>(),
    look: {
      asking: false,
      ended: false,
      preparing: false,
      sessionGone: false,
      usageLimit: null,
      background: null,
    } as JobAgents.JobAgentLook,
    other: null as { readonly instanceId: ProviderInstanceId; readonly model: string } | null,
    onStart: Effect.void as Effect.Effect<void>,
    projects: [] as Array<ProjectId | null>,
    clones: 0,
  };
  const workspaces = yield* SubscriptionRef.make<ReadonlyArray<TaskWorkspace>>([]);
  const snapshotOf = (all: ReadonlyArray<TaskWorkspace>) => ({
    baseDirectory: "/made-up",
    workspaces: all,
  });
  /** Ends the cloning, which goes on until a test says so. */
  const cloned = (result: Pick<TaskWorkspace, "status" | "error">) =>
    SubscriptionRef.update(workspaces, (all) =>
      all.map((workspace) => ({
        ...workspace,
        ...result,
        projectId: result.status === "ready" ? ProjectId.make("made-up-workspace") : null,
      })),
    );
  const followed = yield* Queue.unbounded<FakeThread>();
  const sent = yield* Queue.unbounded<string>();
  // A request that was accepted before changes nothing.
  const ask = (key: string, text: string) =>
    Effect.suspend(() => {
      if (state.keys.has(key)) return Effect.void;
      state.keys.add(key);
      state.texts.push(text);
      return Effect.asVoid(Queue.offer(sent, text));
    });

  const boot = Effect.gen(function* () {
    let runDue: Effect.Effect<void> = Effect.void;
    const reserved = new Map<string, number>();
    const layer = JobService.layer.pipe(
      Layer.provide([
        Layer.succeed(
          JobAgents.JobAgents,
          JobAgents.JobAgents.of({
            start: ({ key, threadId, projectId, text }) =>
              Effect.suspend(() => state.onStart).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    state.threads.add(threadId);
                    state.projects.push(projectId);
                  }),
                ),
                Effect.andThen(ask(key, text)),
              ),
            send: ({ key, text }) => ask(key, text),
            exists: (threadId) => Effect.sync(() => state.threads.has(threadId)),
            follow: (threadId, report) =>
              Effect.gen(function* () {
                if (!state.threads.has(threadId)) return { type: "missing" as const };
                yield* report({ type: "working" });
                const outcome = yield* Deferred.make<JobAgents.JobAgentOutcome>();
                yield* Queue.offer(followed, { outcome, report });
                return yield* Deferred.await(outcome);
              }),
            stop: ({ threadId, gently, team }) =>
              Effect.sync(
                () => void state.stopped.push(`${threadId}:${gently}${team ? ":team" : ""}`),
              ),
            forceStop: ({ threadId }) =>
              Effect.sync(() => void state.stopped.push(`${threadId}:force`)),
            look: () => Effect.sync(() => state.look),
            stopTeams: ({ threadIds }) => Effect.sync(() => void state.halted.push(threadIds)),
            otherAgent: () => Effect.sync(() => state.other),
            // Any `sub-of-<thread>` works for that thread.
            subAgent: (threadId) =>
              Effect.succeed({
                title: "Coder",
                parents: threadId.startsWith("sub-of-")
                  ? [ThreadId.make(threadId.slice("sub-of-".length))]
                  : [],
              }),
            redirect: ({ text }) => Effect.sync(() => void state.redirected.push(text)),
          }),
        ),
        Layer.succeed(
          JobProcesses.JobProcesses,
          JobProcesses.JobProcesses.of({
            read: Effect.sync(() => new Map(state.usage)),
            stopCommand: ({ threadId }) =>
              Effect.sync(() => {
                state.stopped.push(`${threadId}:command`);
                return true;
              }),
          }),
        ),
        Layer.succeed(
          MemoryGate.MemoryGate,
          MemoryGate.MemoryGate.of({
            canStart: (bytes) =>
              Effect.sync(() => {
                const used = [...reserved.values()].reduce((sum, value) => sum + value, 0);
                return bytes <= state.freeBytes - used
                  ? { ok: true, reason: null }
                  : { ok: false, reason: "Not enough free memory." };
              }),
            reserve: (taskId, bytes) => Effect.sync(() => void reserved.set(taskId, bytes)),
            release: (taskId) => Effect.sync(() => void reserved.delete(taskId)),
            critical: Effect.sync(() => state.critical),
            closeLeftovers: Effect.sync(() => void (state.leftoversClosed += 1)),
          }),
        ),
        Layer.succeed(TaskWorkspaceService.TaskWorkspaceService, {
          start: ({ title }: { readonly title: string }) =>
            Effect.gen(function* () {
              state.clones += 1;
              const workspace: TaskWorkspace = {
                id: TaskWorkspaceId.make(`workspace-${state.clones}`),
                slug: "made-up",
                title,
                path: "/made-up/workspace",
                projectId: null,
                status: "cloning",
                error: null,
                repositories: [],
                createdAt: "2026-03-01T00:00:00.000Z",
                lastUsedAt: "2026-03-01T00:00:00.000Z",
                settled: false,
                busy: false,
                measurement: null,
              };
              yield* SubscriptionRef.set(workspaces, [workspace]);
              return workspace;
            }),
          startRetry: () => cloned({ status: "cloning", error: null }),
          list: Effect.map(SubscriptionRef.get(workspaces), snapshotOf),
          subscribe: () => SubscriptionRef.changes(workspaces).pipe(Stream.map(snapshotOf)),
        } as unknown as TaskWorkspaceService.TaskWorkspaceService["Service"]),
        Layer.succeed(MeetingService.MeetingService, {
          list: Effect.succeed({
            sources: [],
            meetings: [],
            tasks: [],
            destinations: [],
            upcoming: [],
          }),
        } as unknown as MeetingService.MeetingService["Service"]),
        Layer.succeed(
          Scheduler.Scheduler,
          Scheduler.Scheduler.of({
            register: (_name, run) =>
              Effect.context<never>().pipe(
                Effect.map((context) => {
                  runDue = run.pipe(Effect.provideContext(context as never), Effect.orDie);
                }),
              ),
          }),
        ),
        ServerSettings.layerTest(),
      ]),
    );
    const jobs = Context.get(yield* Layer.build(layer), JobService.JobService);
    const until = (test: (snapshot: JobsSnapshot) => boolean) =>
      jobs.subscribe().pipe(
        Stream.filter(test),
        Stream.runHead,
        Effect.map((found) => Option.getOrThrow(found)),
      );
    const untilState = (title: string, to: JobTask["state"]) =>
      Effect.map(
        until(({ tasks }) => tasks.some((task) => task.title === title && task.state === to)),
        ({ tasks }) => tasks.find((task) => task.title === title)!,
      );
    const look = Effect.suspend(() => runDue);
    yield* look;
    return { jobs, until, untilState, look };
  });
  const untilCloning = SubscriptionRef.changes(workspaces).pipe(
    Stream.filter((all) => all.some(({ status }) => status === "cloning")),
    Stream.runHead,
  );
  return { state, followed, sent, boot, cloned, untilCloning };
});

const task = (title: string, rest: Partial<JobTaskInput> = {}): JobTaskInput => ({
  title,
  details: `Do ${title}`,
  weightBytes: GiB,
  ...rest,
});
const step = (output: string, input = "vitest run") => ({
  type: "step" as const,
  step: {
    id: "step",
    kind: "command" as const,
    label: input,
    input,
    output,
    open: true,
    background: false,
    startedAt: 0,
  },
});

/** The machine looks every few seconds; a longer gap would be sleep. */
const passing = (look: Effect.Effect<void>) => (minutes: number) =>
  Effect.forEach(
    Array.from({ length: minutes * 2 }),
    () => TestClock.adjust("30 seconds").pipe(Effect.andThen(look)),
    { discard: true },
  );

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layerSecureRandom,
  Sqlite.layerMemory,
);

it.effect("runs a job in order, and learns what each kind of task needs", () =>
  Effect.gen(function* () {
    const { state, followed, boot } = yield* world;
    const { jobs, untilState, look, until } = yield* boot;
    const { jobId } = yield* jobs.add(
      {
        title: "Export",
        tasks: [
          { title: "build", details: "Do build", kind: "build", key: "build" },
          task("review", { dependsOn: ["build"] }),
        ],
      },
      "user",
    );
    const building = yield* untilState("build", "running");
    assert.include(state.texts[0], "Do build");
    const review = (yield* jobs.list).tasks.find(({ title }) => title === "review");
    assert.deepStrictEqual(review?.wait, { type: "dependencies", taskIds: [building.id] });

    state.usage.set(building.threadId!, { memoryBytes: 6 * GiB, commandCpuMs: 0 });
    yield* TestClock.adjust("20 seconds");
    yield* look;
    yield* Deferred.succeed((yield* Queue.take(followed)).outcome, { type: "finished" });
    yield* untilState("review", "running");
    yield* Deferred.succeed((yield* Queue.take(followed)).outcome, { type: "finished" });
    yield* until(({ settledCount }) => settledCount === 1);

    const { changes } = yield* jobs.read({ jobId });
    assert.deepStrictEqual(
      changes.filter(({ taskId }) => taskId === building.id).map(({ to }) => to),
      ["planned", "queued", "allocated", "running", "checking", "done"],
    );
    assert.strictEqual((yield* jobs.settled({})).jobs[0]?.id, jobId);
    yield* jobs.stopAll;
    yield* jobs.add({ tasks: [{ title: "later", details: "", kind: "build" }] }, "user");
    const [later] = (yield* jobs.list).tasks;
    assert.strictEqual(later?.weightBytes, 6 * GiB);
    assert.deepStrictEqual(later?.wait, { type: "held" });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("after a restart queued tasks stay queued and running ones are never started twice", () =>
  Effect.gen(function* () {
    const { state, followed, boot } = yield* world;
    state.freeBytes = 2.5 * GiB;
    yield* Effect.gen(function* () {
      const { jobs, untilState } = yield* boot;
      yield* jobs.add({ tasks: [task("kept"), task("deleted"), task("queued")] }, "user");
      yield* untilState("kept", "running");
      const deleted = yield* untilState("deleted", "running");
      state.threads.delete(deleted.threadId!);
    }).pipe(Effect.scoped);
    yield* Queue.clear(followed);
    // Only two fit, so what starts now shows whether the running one still holds its memory.
    state.freeBytes = 1.5 * GiB;

    const { untilState, jobs } = yield* boot;
    const deleted = yield* untilState("deleted", "failed");
    assert.include(deleted.reason, "no longer exists");
    const { tasks } = yield* jobs.list;
    const byTitle = new Map(tasks.map((item) => [item.title, item]));
    assert.strictEqual(byTitle.get("kept")?.state, "running");
    assert.strictEqual(byTitle.get("kept")?.attempts, 1);
    assert.strictEqual(byTitle.get("queued")?.state, "queued");
    assert.strictEqual(byTitle.get("queued")?.wait?.type, "memory");
    assert.strictEqual(state.texts.length, 2);
    // It is followed again, so its end still counts, and then the queued one gets its turn.
    yield* Deferred.succeed((yield* Queue.take(followed)).outcome, { type: "finished" });
    yield* untilState("queued", "running");
    assert.strictEqual(state.texts.length, 3);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a restart in the middle of a start neither loses nor doubles it", () =>
  Effect.gen(function* () {
    const { state, boot } = yield* world;
    const starting = yield* Deferred.make<void>();
    state.onStart = Deferred.succeed(starting, undefined).pipe(Effect.andThen(Effect.never));
    yield* Effect.gen(function* () {
      const { jobs } = yield* boot;
      yield* jobs.add({ tasks: [task("export")] }, "user");
      yield* Deferred.await(starting);
    }).pipe(Effect.scoped);
    state.onStart = Effect.void;
    const { untilState } = yield* boot;
    const running = yield* untilState("export", "running");
    assert.strictEqual(running.attempts, 1);
    assert.strictEqual(state.texts.length, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("stops everything after the current steps, and goes on in the same threads", () =>
  Effect.gen(function* () {
    const { state, followed, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    const { threadId } = yield* untilState("export", "running");
    yield* jobs.stopAll;
    assert.strictEqual((yield* jobs.list).tasks[0]?.pausing, "asked");
    yield* Deferred.succeed((yield* Queue.take(followed)).outcome, { type: "finished" });
    yield* untilState("export", "paused");
    assert.deepStrictEqual(state.stopped, [`${threadId}:true`]);
    assert.deepStrictEqual(state.halted, [[threadId!]]);
    yield* look;
    assert.strictEqual((yield* jobs.list).tasks[0]?.state, "paused");

    yield* jobs.startAgain;
    const again = yield* untilState("export", "running");
    assert.strictEqual(again.threadId, threadId);
    assert.strictEqual(again.attempts, 1);
    assert.include(state.texts[1], "Go on with the task");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("forces a memory pause that hangs on its step, and starts the task again", () =>
  Effect.gen(function* () {
    const { state, followed, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    yield* jobs.add({ tasks: [task("first"), task("second", { priority: "low" })] }, "user");
    yield* untilState("first", "running");
    const { threadId } = yield* untilState("second", "running");
    yield* Queue.take(followed);
    const second = yield* Queue.take(followed);

    state.critical = true;
    yield* passing(look)(1);
    assert.strictEqual(state.leftoversClosed, 1);
    assert.deepStrictEqual(state.stopped, [`${threadId}:true`]);
    // Its step never ends, so the pause can't take effect by itself.
    yield* passing(look)(3);
    assert.include(state.stopped, `${threadId}:false`);

    state.critical = false;
    yield* Deferred.succeed(second.outcome, { type: "stopped" });
    yield* untilState("second", "running");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("tasks that agents take from emails wait for the user's yes", () =>
  Effect.gen(function* () {
    const { state, boot } = yield* world;
    const { jobs, untilState } = yield* boot;
    const { taskIds } = yield* jobs.add(
      { tasks: [task("reply", { source: { type: "email" } })] },
      "agent",
    );
    assert.strictEqual((yield* jobs.list).tasks[0]?.state, "waiting_for_approval");
    const refused = yield* Effect.flip(jobs.control({ taskIds, action: "approve" }, "agent"));
    assert.include(refused.message, "Only the user");
    assert.strictEqual(state.texts.length, 0);
    yield* jobs.control({ taskIds, action: "approve" }, "user");
    yield* untilState("reply", "running");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("looks into a silent task, fixes it step by step and then asks the user", () =>
  Effect.gen(function* () {
    const { state, followed, sent, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    const { jobId } = yield* jobs.add({ tasks: [task("export")] }, "user");
    const { threadId } = yield* untilState("export", "running");
    yield* Queue.take(sent);
    const { report } = yield* Queue.take(followed);
    yield* report(step("one"));
    const wait = passing(look);
    state.usage.set(threadId!, { memoryBytes: GiB, commandCpuMs: 0 });
    yield* wait(5);
    yield* report(step("one two"));
    yield* wait(9);
    assert.strictEqual(state.texts.length, 1);
    yield* wait(1);
    assert.include(yield* Queue.take(sent), "Eir stopped that command");
    assert.deepStrictEqual(state.stopped, [`${threadId}:command`]);

    // Nothing helped: the second fix goes on in the same thread, the third time the user hears of it.
    yield* wait(10);
    assert.include(yield* Queue.take(sent), "don't start over");
    assert.deepStrictEqual(state.stopped.slice(1), [`${threadId}:force`]);
    yield* Queue.take(followed);
    yield* wait(10);
    const asked = yield* untilState("export", "waiting_for_user");
    assert.strictEqual(asked.needs, "help");
    assert.strictEqual(asked.attempts, 1);
    const [detail] = (yield* jobs.read({ jobId })).tasks;
    assert.deepStrictEqual(
      detail?.checks.map(({ cause, action, helped }) => [cause, action, helped]),
      [
        ["hung_command", "stop_command", false],
        ["hung_command", "restart", false],
        ["lost_connection", "ask_user", null],
      ],
    );
    assert.strictEqual(state.texts.length, 3);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("never stops a command that waits, and asks the user after a while", () =>
  Effect.gen(function* () {
    const { state, followed, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    yield* jobs.add({ tasks: [task("release")] }, "user");
    const { threadId } = yield* untilState("release", "running");
    const { report } = yield* Queue.take(followed);
    yield* report(step("", "gh run watch 12"));
    state.usage.set(threadId!, { memoryBytes: GiB, commandCpuMs: 0 });
    const wait = passing(look);
    yield* wait(51);
    const [watching] = (yield* jobs.list).tasks;
    assert.deepStrictEqual(
      [watching?.state, watching?.lastCheck?.cause, watching?.lastCheck?.action],
      ["running", "waiting_command", "look_again"],
    );
    yield* wait(10);
    assert.strictEqual((yield* untilState("release", "waiting_for_user")).needs, "help");
    // CI ends, and the task goes on without anybody.
    yield* report(step("all green", "gh run watch 12"));
    yield* untilState("release", "running");
    assert.deepStrictEqual(state.stopped, []);
    assert.strictEqual(state.texts.length, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("starts a task again whose agent never gave a sign", () =>
  Effect.gen(function* () {
    const { state, sent, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    const { threadId } = yield* untilState("export", "running");
    yield* Queue.take(sent);
    yield* passing(look)(10);
    assert.include(yield* Queue.take(sent), "Do export");
    assert.deepStrictEqual(state.stopped, [`${threadId}:force`]);
    assert.strictEqual((yield* jobs.list).tasks[0]?.lastCheck?.cause, "no_start");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("tries a start that hangs again, then gives it up", () =>
  Effect.gen(function* () {
    const { state, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    let tries = 0;
    state.onStart = Effect.sync(() => void tries++).pipe(Effect.andThen(Effect.never));
    const { taskIds } = yield* jobs.add({ tasks: [task("export")] }, "user");
    yield* passing(look)(31);
    const failed = yield* untilState("export", "failed");
    assert.include(failed.reason, "did not start");
    assert.strictEqual(tries, 3);
    state.onStart = Effect.void;
    yield* jobs.control({ taskIds, action: "retry" }, "user");
    yield* untilState("export", "running");
    assert.strictEqual(state.texts.length, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("clones a workspace first, and keeps it when the clone fails or Eir restarts", () =>
  Effect.gen(function* () {
    const { state, boot, cloned, untilCloning } = yield* world;
    const taskIds = yield* Effect.gen(function* () {
      const { jobs, until, untilState } = yield* boot;
      const added = yield* jobs.add(
        { tasks: [task("export", { repositories: [{ source: "https://example.com/app.git" }] })] },
        "user",
      );
      yield* until(({ tasks }) => tasks[0]?.workspaceId === "workspace-1");
      yield* cloned({ status: "failed", error: "No access." });
      const failed = yield* untilState("export", "failed");
      assert.strictEqual(failed.reason, "Couldn't prepare the workspace: No access.");
      yield* jobs.control({ taskIds: added.taskIds, action: "retry" }, "user");
      yield* untilCloning;
      return added.taskIds;
    }).pipe(Effect.scoped);
    yield* cloned({ status: "failed", error: "Eir stopped while cloning." });
    const { untilState } = yield* boot;
    yield* untilCloning;
    yield* cloned({ status: "ready", error: null });
    const running = yield* untilState("export", "running");
    assert.deepStrictEqual([running.id, running.projectId], [taskIds[0], "made-up-workspace"]);
    assert.deepStrictEqual(state.projects, [ProjectId.make("made-up-workspace")]);
    assert.strictEqual(state.clones, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("hands a task over when its agent reached a limit", () =>
  Effect.gen(function* () {
    const { state, followed, sent, boot } = yield* world;
    const { jobs, untilState, until } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    yield* untilState("export", "running");
    yield* Queue.take(sent);
    state.other = { instanceId: "other" as ProviderInstanceId, model: "made-up" };
    state.look = {
      ...state.look,
      ended: true,
      usageLimit: { until: null, resumesItself: false },
    };
    yield* Deferred.succeed((yield* Queue.take(followed)).outcome, {
      type: "failed",
      reason: "Limit reached.",
      stall: "usage_limit",
    });
    yield* Queue.take(sent);
    const { tasks } = yield* until(({ tasks: [first] }) => first?.modelSelection !== null);
    assert.strictEqual(tasks[0]?.state, "running");
    assert.strictEqual(tasks[0]?.modelSelection?.instanceId, "other");
    assert.strictEqual(tasks[0]?.lastCheck?.action, "hand_over");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a machine that slept did not stall", () =>
  Effect.gen(function* () {
    const { state, boot } = yield* world;
    const { jobs, untilState, look } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    yield* untilState("export", "running");
    yield* TestClock.adjust("8 hours");
    yield* look;
    yield* TestClock.adjust("30 seconds");
    yield* look;
    assert.isNull((yield* jobs.list).tasks[0]?.lastCheck);
    assert.strictEqual(state.texts.length, 1);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps an instruction for a task that has no agent yet", () =>
  Effect.gen(function* () {
    const { state, sent, boot } = yield* world;
    const { jobs } = yield* boot;
    const { taskIds } = yield* jobs.add(
      { tasks: [task("export", { needsApproval: true })] },
      "user",
    );
    yield* jobs.control({ taskIds, action: "note", reason: "Keep the old columns" }, "user");
    yield* jobs.control({ taskIds, action: "approve" }, "user");
    yield* Queue.take(sent);
    assert.include(state.texts[0], "Keep the old columns");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("gives a task's lead its workspace, once", () =>
  Effect.gen(function* () {
    const { state, boot, cloned, untilCloning } = yield* world;
    const { jobs, untilState } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    const { threadId } = yield* untilState("export", "running");
    const repositories = [{ source: "/made-up/repo" }];
    const asked = yield* Effect.forkChild(jobs.workspaceFor({ threadId: threadId!, repositories }));
    yield* untilCloning;
    yield* cloned({ status: "ready", error: null });
    assert.strictEqual((yield* Fiber.join(asked)).path, "/made-up/workspace");
    yield* jobs.workspaceFor({ threadId: threadId!, repositories });
    assert.strictEqual(state.clones, 1);
    assert.strictEqual((yield* jobs.list).tasks[0]?.workspaceId, "workspace-1");
    const stranger = yield* Effect.flip(
      jobs.workspaceFor({ threadId: ThreadId.make("made-up-other"), repositories }),
    );
    assert.include(stranger.message, "leads no open task");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("keeps a sub agent read-only until the user steps in, and tells its lead once", () =>
  Effect.gen(function* () {
    const { state, boot, sent } = yield* world;
    const { jobs, untilState } = yield* boot;
    yield* jobs.add({ tasks: [task("export")] }, "user");
    const { id, threadId } = yield* untilState("export", "running");
    yield* Queue.take(sent);
    const sub = ThreadId.make(`sub-of-${threadId}`);
    const watched = yield* Effect.flip(jobs.refuseWatched(sub));
    assert.include(watched.message, "Step in first");
    const stepIn = { taskIds: [id], action: "step_in" as const, threadId: sub };
    yield* jobs.control(stepIn, "user");
    yield* jobs.control(stepIn, "user");
    assert.include(yield* Queue.take(sent), "I stepped into");
    yield* jobs.refuseWatched(sub);
    // Saved with the task, so it holds after a restart.
    assert.deepStrictEqual((yield* (yield* boot).jobs.list).tasks[0]?.steppedIn, [sub]);
    yield* jobs.control({ ...stepIn, action: "restart_agent" }, "user");
    assert.include(yield* Queue.take(sent), "I restarted");
    assert.lengthOf(state.redirected, 1);
    yield* jobs.control({ ...stepIn, action: "step_out" }, "user");
    assert.include(yield* Queue.take(sent), "handed");
    yield* Effect.flip(jobs.refuseWatched(sub));
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("holds a suggestion until the user takes it", () =>
  Effect.gen(function* () {
    const { boot } = yield* world;
    const { jobs } = yield* boot;
    const { taskIds } = yield* jobs.add(
      { tasks: [task("Draft the estimate?", { suggestion: "from Tuesday's meeting" })] },
      "agent",
    );
    const [offered] = (yield* jobs.list).tasks;
    assert.strictEqual(offered?.state, "waiting_for_approval");
    assert.strictEqual(offered?.suggestion, "from Tuesday's meeting");
    yield* jobs.control({ taskIds, action: "cancel" }, "user");
    const retried = yield* Effect.flip(jobs.control({ taskIds, action: "retry" }, "agent"));
    assert.include(retried.message, "only the user");
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
