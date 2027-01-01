import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { LearningSnapshot } from "@t3tools/contracts/learning";
import type { LearningGenerationResult } from "@t3tools/provider-core/server/textGeneration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as LearnedStore from "./LearnedStore.ts";
import * as LearningService from "./LearningService.ts";

const PROJECT = { id: "shop", title: "shop", workspaceRoot: "/work/shop" };

const suggestion = (title: string, quote: string, rest: object = {}) => ({
  kind: "behaviour",
  title,
  body: title,
  reason: "You asked for it.",
  quotes: [quote],
  project: "",
  contradicts: "",
  ...rest,
});

const setup = () => {
  const state = {
    prompts: [] as Array<string>,
    answer: { proposals: [] } as LearningGenerationResult,
  };
  // The real one would run the check on its own beside the test.
  const scheduler = Layer.succeed(
    Scheduler.Scheduler,
    Scheduler.Scheduler.of({ register: () => Effect.void }),
  );
  const layer = LearningService.layer.pipe(
    Layer.provideMerge(LearnedStore.layer),
    Layer.provide(scheduler),
    Layer.provide(
      Layer.succeed(TextGeneration.TextGeneration, {
        generateLearning: (input: TextGeneration.LearningGenerationInput) =>
          Effect.sync(() => {
            state.prompts.push(input.prompt);
            return state.answer;
          }),
      } as unknown as TextGeneration.TextGeneration["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProjectService.ProjectService, {
        listShells: () => Effect.succeed([PROJECT]),
      } as unknown as ProjectService.ProjectService["Service"]),
    ),
    Layer.provide(
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        listActiveThreads: () =>
          Effect.succeed([{ id: "thread-1", title: "Fix the cart", projectId: PROJECT.id }]),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
    ),
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest("/work", { prefix: "eir-learning-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return { state, layer };
};

const say = (id: string, createdAt: string, text: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({ createdBy: "user", creationSource: "web", text });
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES (${id}, 'thread-1', 'user', 0, ${createdAt}, ${createdAt}, ${payload})
    `;
  });

const read = Effect.gen(function* () {
  const service = yield* LearningService.LearningService;
  const first = yield* service.subscribe().pipe(Stream.runHead);
  return Option.getOrThrow(first) as LearningSnapshot;
});

const runDue = LearningService.LearningService.pipe(Effect.flatMap((service) => service.runDue));

const oneDay = TestClock.adjust("24 hours").pipe(Effect.andThen(runDue));

const { state, layer } = setup();

it.layer(layer)("LearningService", (it) => {
  it.effect("suggests only what was really said and keeps nothing without a yes", () =>
    Effect.gen(function* () {
      const service = yield* LearningService.LearningService;
      const store = yield* LearnedStore.LearnedStore;
      const fileSystem = yield* FileSystem.FileSystem;

      yield* service.runDue; // Starts the clock; nothing older is read.
      yield* say("m1", "1970-01-01T01:00:00.000Z", "Too long, just tell me what to do.");
      yield* say("m2", "1970-01-01T01:01:00.000Z", "This repo uses pnpm, not npm.");
      state.answer = {
        proposals: [
          suggestion("Answer first", "just tell me what to do"),
          suggestion("Made up", "please delete everything"),
          suggestion("Use pnpm", "This repo uses pnpm", { kind: "rule" }),
        ],
      };
      yield* oneDay;

      const found = (yield* read).proposals;
      assert.deepEqual(found.map(({ title }) => title).toSorted(), ["Answer first", "Use pnpm"]);
      assert.deepEqual(yield* store.list, []);

      const id = (title: string) => found.find((proposal) => proposal.title === title)!.id;
      yield* service.decide({ proposalId: id("Answer first"), decision: "no" });
      yield* service.decide({ proposalId: id("Use pnpm"), decision: "keep" });
      const [kept] = yield* store.list;
      assert.equal(kept?.id, "project-rules/use-pnpm.md");
      assert.equal(kept?.project, PROJECT.workspaceRoot);

      // No new messages, no model call.
      yield* oneDay;
      assert.equal(state.prompts.length, 1);

      // A turned down idea does not come back, under the same name or another.
      yield* say("m3", "1970-01-03T01:00:00.000Z", "Too long, just tell me what to do.");
      state.answer = {
        proposals: [
          suggestion("Answer first", "Too long, just tell"),
          suggestion("Be brief", "just tell me what to do"),
        ],
      };
      yield* oneDay;
      assert.equal(state.prompts.length, 2);
      assert.deepEqual((yield* read).proposals, []);

      // A project rule reaches only its project, once per session, and hand edits count.
      const turn = (projectNames: ReadonlyArray<string>, hasHistory: boolean) =>
        store.forTurn({ sessionKey: "a", nativeThreadId: "n", hasHistory, projectNames });
      assert.equal((yield* turn(["/work/other"], false)).text, "");
      const first = yield* turn([PROJECT.workspaceRoot], false);
      assert.include(first.text, "Use pnpm");
      yield* first.sent;
      assert.equal((yield* turn([PROJECT.workspaceRoot], true)).text, "");
      yield* fileSystem.writeFileString(
        `${store.directory}/behaviours/by-hand.md`,
        "Write dates in full.\n",
      );
      assert.include((yield* turn([PROJECT.workspaceRoot], true)).text, "Write dates in full.");

      yield* service.forget;
      assert.equal((yield* turn(["/work/other"], false)).text, "");
    }),
  );
});
