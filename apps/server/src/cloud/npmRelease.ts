import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import { cliReleaseIndexPageUrl, newestCliReleaseVersion } from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";

// Eir has no npm package (`t3` on npm is another app), so release tracks are read from Eir's
// GitHub releases. The service keeps its old name because it is part of the RPC contract.
const ReleaseIndex = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({ tag_name: Schema.String, draft: Schema.optionalKey(Schema.Boolean) }),
  ),
);
const decodeReleaseIndex = Schema.decodeUnknownEffect(ReleaseIndex);
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const cache = yield* Cache.makeWith(
    Effect.fn("NpmRelease.lookup")(function* (spec: string) {
      const unreachable = new ServerNpmReleaseError({
        reason: "Could not read Eir's releases on GitHub.",
      });
      const releases = yield* Effect.gen(function* () {
        const response = yield* http.get(cliReleaseIndexPageUrl(1));
        if (response.status === 404) return [];
        if (response.status < 200 || response.status >= 300) return yield* unreachable;
        return yield* decodeReleaseIndex(yield* response.text);
      }).pipe(
        Effect.timeout(Duration.seconds(15)),
        Effect.mapError(() => unreachable),
      );
      const version =
        spec === "latest" || spec === "nightly"
          ? newestCliReleaseVersion(releases, spec === "latest" ? "stable" : "nightly")
          : releases.some((release) => !release.draft && release.tag_name === `v${spec}`)
            ? spec
            : undefined;
      return version === undefined ? null : { version };
    }),
    {
      capacity: 32,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
    },
  );
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make());
