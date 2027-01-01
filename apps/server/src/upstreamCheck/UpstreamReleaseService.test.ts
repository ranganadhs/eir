import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UpstreamReleaseService from "./UpstreamReleaseService.ts";

const setup = () => {
  const state = {
    tag: "v1.0.0",
    asked: [] as Array<string>,
    runDue: Effect.void as Effect.Effect<void>,
  };
  const layer = UpstreamReleaseService.layer.pipe(
    Layer.provide([
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            state.asked.push(request.url);
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                tag_name: state.tag,
                body: "Faster.",
                html_url: "https://evil.example",
              }),
            );
          }),
        ),
      ),
      Layer.succeed(
        Scheduler.Scheduler,
        Scheduler.Scheduler.of({
          register: (_name, run) =>
            Effect.context<never>().pipe(
              Effect.map((context) => {
                state.runDue = run.pipe(Effect.provideContext(context as never), Effect.orDie);
              }),
            ),
        }),
      ),
      ServerSettings.layerTest(),
    ]),
    Layer.provideMerge(Sqlite.layerMemory),
  );
  return { state, layer };
};

it.effect("asks once a day, also after a long sleep, and announces only a newer release", () => {
  const { state, layer } = setup();
  return Effect.gen(function* () {
    const releases = yield* UpstreamReleaseService.UpstreamReleaseService;
    yield* state.runDue;
    // The first release seen is where counting starts.
    assert.isNull((yield* releases.get).release);
    yield* TestClock.adjust("23 hours");
    yield* state.runDue;
    assert.strictEqual(state.asked.length, 1);

    state.tag = "v1.1.0";
    yield* TestClock.adjust("5 days");
    yield* state.runDue;
    yield* state.runDue;
    assert.strictEqual(state.asked.length, 2);
    const { release } = yield* releases.get;
    assert.strictEqual(release?.tag, "v1.1.0");
    assert.strictEqual(release?.url, "https://github.com/pingdotgg/t3code/releases/tag/v1.1.0");

    yield* releases.dismiss("v1.1.0");
    assert.isNull((yield* releases.get).release);
  }).pipe(Effect.provide(layer));
});

it("accepts only a GitHub repository address", () => {
  const { githubRepository } = UpstreamReleaseService;
  assert.strictEqual(githubRepository("https://github.com/owner/app.git"), "owner/app");
  assert.strictEqual(githubRepository("github.com/owner/app/"), "owner/app");
  assert.isNull(githubRepository(""));
  assert.isNull(githubRepository("https://example.com/owner/app"));
});
