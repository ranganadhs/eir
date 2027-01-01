import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import * as Fiber from "effect/Fiber";

import * as NpmRelease from "./npmRelease.ts";

const nightly = "0.1.5-nightly.20261030.1";
const index = JSON.stringify([
  { tag_name: "v0.2.0", draft: true },
  { tag_name: `v${nightly}` },
  { tag_name: "v0.1.4" },
]);

const makeService = (respond: (url: string) => Response, urls: string[] = []) =>
  NpmRelease.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        urls.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request.url)));
      }),
    ),
  );

it.effect.each([
  { spec: "latest", found: { version: "0.1.4" } },
  { spec: "nightly", found: { version: nightly } },
  { spec: "0.1.4", found: { version: "0.1.4" } },
  { spec: "9.9.9", found: null },
  { spec: "0.2.0", found: null },
])("reads $spec from Eir's releases only", ({ spec, found }) =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService(() => new Response(index), urls);
    expect(yield* service.get({ spec })).toEqual(found);
    expect(yield* service.get({ spec })).toEqual(found);
    expect(urls).toEqual([
      "https://api.github.com/repos/ranganadhs/eir/releases?per_page=100&page=1",
    ]);
    yield* TestClock.adjust("1 minute");
    yield* service.get({ spec });
    expect(urls).toHaveLength(2);
  }),
);

it.effect("reports no release while none is published", () =>
  Effect.gen(function* () {
    const service = yield* makeService(() => new Response("[]"));
    expect(yield* service.get({ spec: "latest" })).toBeNull();
  }),
);

it.effect("reports an unavailable lookup, and retries it instead of caching the failure", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService(() => {
      calls += 1;
      if (calls === 1) return new Response("sensitive", { status: 500 });
      if (calls === 2) return new Response(new ReadableStream());
      return new Response(index);
    });
    const first = yield* service.get({ spec: "latest" }).pipe(Effect.result);
    expect(Result.isFailure(first)).toBe(true);
    if (Result.isFailure(first)) {
      expect(first.failure).toBeInstanceOf(ServerNpmReleaseError);
      expect(first.failure.message).not.toContain("sensitive");
    }
    const stalled = yield* service.get({ spec: "latest" }).pipe(Effect.result, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    expect(Result.isFailure(yield* Fiber.join(stalled))).toBe(true);
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: "0.1.4" });
  }),
);

it.effect("rejects invalid release specs before asking GitHub", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService(() => new Response(index), urls);
    const result = yield* service.get({ spec: "--registry=x" }).pipe(Effect.result);
    expect(Result.isFailure(result)).toBe(true);
    expect(urls).toEqual([]);
  }),
);
