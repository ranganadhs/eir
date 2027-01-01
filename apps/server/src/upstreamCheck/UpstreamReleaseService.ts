import {
  TaskWorkspacesError,
  UpstreamRelease,
  type UpstreamReleaseSnapshot,
} from "@t3tools/contracts/taskWorkspaces";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";

import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS = 60 * 60 * 1000;
const NOTES_LIMIT = 20_000;

const State = Schema.Struct({
  repository: Schema.String,
  latest: Schema.NullOr(UpstreamRelease),
  seenTag: Schema.NullOr(Schema.String),
  nextCheckAt: Schema.Number,
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const encodeState = Schema.encodeSync(StateJson);
const decodeState = Schema.decodeUnknownEffect(StateJson);

const GithubRelease = Schema.Struct({
  tag_name: Schema.String,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  published_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeRelease = Schema.decodeUnknownEffect(GithubRelease);

/** `owner/repo` of a github.com address, or null for anything else, including empty. */
export function githubRepository(address: string): string | null {
  const match = /^(?:https:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
    address.trim(),
  );
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Once a day, looks at the public releases of the app this one came from and offers a new one as a
 * notice. It only reads: nothing is downloaded, installed or changed.
 */
export class UpstreamReleaseService extends Context.Service<
  UpstreamReleaseService,
  {
    readonly get: Effect.Effect<UpstreamReleaseSnapshot, TaskWorkspacesError>;
    readonly subscribe: () => Stream.Stream<UpstreamReleaseSnapshot, TaskWorkspacesError>;
    readonly dismiss: (tag: string) => Effect.Effect<void, TaskWorkspacesError>;
  }
>()("t3/upstreamCheck/UpstreamReleaseService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const http = yield* HttpClient.HttpClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scheduler = yield* Scheduler.Scheduler;
  const changes = yield* PubSub.sliding<void>(1);

  const stored = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.tapError((cause) => Effect.logWarning("Release check storage failed", { cause })),
      Effect.mapError(
        () => new TaskWorkspacesError({ message: "The release check could not be read or saved." }),
      ),
    );

  const read = stored(
    sql<{ readonly state: string }>`
      SELECT state_json AS "state" FROM upstream_release_state WHERE id = 1
    `.pipe(
      Effect.flatMap((rows) =>
        rows[0] ? decodeState(rows[0].state) : Effect.succeed<State | null>(null),
      ),
    ),
  );
  const write = (state: State) =>
    stored(
      sql`
        INSERT INTO upstream_release_state (id, state_json) VALUES (1, ${encodeState(state)})
        ON CONFLICT (id) DO UPDATE SET state_json = excluded.state_json
      `,
    ).pipe(Effect.andThen(PubSub.publish(changes, undefined)), Effect.asVoid);

  const repository = stored(settings.getSettings).pipe(
    Effect.map((current) => githubRepository(current.upstreamReleaseRepository)),
  );

  const fetchLatest = Effect.fn("UpstreamReleaseService.fetchLatest")(function* (name: string) {
    const response = yield* http.execute(
      HttpClientRequest.get(`https://api.github.com/repos/${name}/releases/latest`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/vnd.github+json",
          "user-agent": "eir",
        }),
      ),
    );
    // A repository with no releases answers 404.
    if (response.status === 404) return null;
    if (response.status !== 200) {
      return yield* new TaskWorkspacesError({ message: `GitHub answered ${response.status}.` });
    }
    const release = yield* response.json.pipe(Effect.flatMap(decodeRelease));
    return {
      tag: release.tag_name.slice(0, 100),
      name: (release.name || release.tag_name).slice(0, 200),
      notes: (release.body ?? "").slice(0, NOTES_LIMIT),
      // Built here, so the link cannot point anywhere the answer chose.
      url: `https://github.com/${name}/releases/tag/${encodeURIComponent(release.tag_name)}`,
      publishedAt: release.published_at ?? null,
    } satisfies UpstreamRelease;
  }, Effect.timeout("20 seconds"));

  // Due by the clock, not by a timer, so a sleep of several days is followed by one check.
  const runDue = Effect.gen(function* () {
    const name = yield* repository;
    if (name === null) return;
    const saved = yield* read;
    const state: State =
      saved?.repository === name
        ? saved
        : { repository: name, latest: null, seenTag: null, nextCheckAt: 0 };
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (now < state.nextCheckAt) return;
    yield* fetchLatest(name).pipe(
      Effect.matchEffect({
        onSuccess: (latest) =>
          write({
            ...state,
            latest,
            // The release current at the first look is the starting point, not news.
            seenTag: state.seenTag ?? latest?.tag ?? null,
            nextCheckAt: now + CHECK_EVERY_MS,
          }),
        onFailure: (error) =>
          Effect.logDebug("Release check failed", { error }).pipe(
            Effect.andThen(write({ ...state, nextCheckAt: now + RETRY_AFTER_MS })),
          ),
      }),
    );
  });

  const get: UpstreamReleaseService["Service"]["get"] = Effect.gen(function* () {
    const name = yield* repository;
    const state = yield* read;
    const latest = name !== null && state?.repository === name ? state.latest : null;
    return { release: latest !== null && latest.tag !== state?.seenTag ? latest : null };
  });

  const dismiss = Effect.fn("UpstreamReleaseService.dismiss")(function* (tag: string) {
    const state = yield* read;
    if (state !== null) yield* write({ ...state, seenTag: tag });
  });

  yield* scheduler.register("upstream-release", runDue);

  return UpstreamReleaseService.of({
    get,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.fromEffect(get),
            Stream.merge(
              Stream.fromSubscription(subscription),
              settings.streamChanges.pipe(Stream.map(() => undefined)),
            ).pipe(Stream.mapEffect(() => get)),
          );
        }),
      ),
    dismiss,
  });
});

export const layer = Layer.effect(UpstreamReleaseService, make);
