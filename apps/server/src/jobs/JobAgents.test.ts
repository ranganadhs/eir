import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as JobAgents from "./JobAgents.ts";

const layer = JobAgents.layer.pipe(
  Layer.provide([
    ProviderRegistry.layerEmpty,
    ServerSettings.layerTest(),
    NodeServices.layer,
    CommandOutputHub.layer,
  ]),
  Layer.provideMerge(makeScheduledTaskServiceLayer()),
);

it.effect("starts a task's thread once, and follows it to its end and through another turn", () =>
  Effect.gen(function* () {
    const agents = yield* JobAgents.JobAgents;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("job-made-up-1");
    assert.isFalse(yield* agents.exists(threadId));
    const start = {
      key: "job-made-up-start-1",
      threadId,
      projectId: null,
      workspacePath: null,
      title: "Export",
      text: "Add the export",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    };
    yield* agents.start(start);
    // What a restart does when it can't know whether the first request arrived.
    yield* agents.start(start);
    assert.isTrue(yield* agents.exists(threadId));
    const runs = Effect.map(
      threads.getThreadRecords(threadId, ["runs"]),
      (records) => records.runs,
    );
    assert.strictEqual((yield* runs).length, 1);

    const reports = yield* Queue.unbounded<JobAgents.JobAgentReport>();
    const follow = agents.follow(threadId, (report) => Effect.asVoid(Queue.offer(reports, report)));
    const first = yield* Effect.forkChild(follow);
    assert.deepStrictEqual(yield* Queue.take(reports), { type: "working" });
    const [run] = yield* runs;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:made-up"),
          type: "run.updated",
          threadId,
          runId: run!.id,
          occurredAt: now,
          payload: { ...run!, status: "completed", completedAt: now },
        },
      ],
    });
    assert.deepStrictEqual(yield* Fiber.join(first), { type: "finished" });

    yield* agents.send({ key: "job-made-up-send", threadId, text: "Go on", modelSelection: null });
    yield* agents.send({ key: "job-made-up-send", threadId, text: "Go on", modelSelection: null });
    assert.strictEqual((yield* runs).length, 2);
    const second = yield* Effect.forkChild(follow);
    assert.deepStrictEqual(yield* Queue.take(reports), { type: "working" });
    assert.isFalse((yield* agents.look(threadId)).ended);
    yield* agents.stop({ key: "job-made-up-stop", threadId, gently: true, reason: "Paused" });
    assert.deepStrictEqual(yield* Fiber.join(second), { type: "stopped" });
    assert.isTrue((yield* agents.look(threadId)).ended);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("tells a task lead when a sub agent goes quiet", () =>
  Effect.gen(function* () {
    const agents = yield* JobAgents.JobAgents;
    const eventSink = yield* EventSink.EventSinkV2;
    const lead = ThreadId.make("job-made-up-lead");
    const child = ThreadId.make("made-up-sub-agent");
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    for (const threadId of [lead, child]) {
      yield* agents.start({
        key: `start-${threadId}`,
        threadId,
        projectId: null,
        workspacePath: null,
        title: "Export",
        text: "Add the export",
        modelSelection,
      });
    }
    // Without a provider, only a thread with no open turn shows a new message at once.
    yield* agents.stop({ key: "stop-sub-agent", threadId: child, gently: false, reason: "Paused" });
    const reports = yield* Queue.unbounded<JobAgents.JobAgentReport>();
    yield* Effect.forkChild(
      agents.follow(lead, (report) => Effect.asVoid(Queue.offer(reports, report))),
    );
    yield* Queue.take(reports);
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:made-up-sub-agent"),
          type: "turn-item.updated",
          threadId: lead,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("item:made-up-sub-agent"),
            threadId: lead,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 900,
            status: "running",
            title: "Tests",
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "subagent",
            subagentId: NodeId.make("node:made-up-sub-agent"),
            origin: "app_owned",
            driver: ProviderDriverKind.make("codex"),
            providerInstanceId: modelSelection.instanceId,
            childThreadId: child,
            prompt: "Run the tests",
            result: null,
          },
        },
      ],
    });
    // The sub agent is reported as a step once it is watched.
    yield* Queue.take(reports);
    // A message to a busy thread reaches its timeline only through a provider; it is still sent.
    const told = (words: string) =>
      eventSink.stream({ threadId: lead, eventType: "message.updated" }).pipe(
        Stream.filter(
          ({ event }) => event.type === "message.updated" && event.payload.text.includes(words),
        ),
        Stream.runHead,
      );
    assert.deepStrictEqual(yield* agents.subAgent(child), { title: "Export", parents: [] });
    const quiet = yield* Effect.forkChild(told("nothing new"), { startImmediately: true });
    yield* TestClock.adjust("12 minutes");
    yield* Fiber.join(quiet);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
