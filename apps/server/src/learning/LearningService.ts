import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  LearningError,
  LearningProposal,
  LearningSettings,
  LearningSnapshot,
  type LearningConfigureInput,
  type LearningDecideInput,
  type LearningItemInput,
  type LearningSaveItemInput,
} from "@t3tools/contracts/learning";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { learnableText, StoredMessage } from "./collect.ts";
import * as LearnedStore from "./LearnedStore.ts";
import { buildLearningPrompt, proposalsFrom, type LearnableMessage } from "./learningPrompt.ts";

const DEFAULT_SETTINGS: LearningSettings = {
  enabled: true,
  reviewTime: "21:00",
  skipProjects: [],
  unusedAfterDays: null,
};
const RETRY_AFTER_MS = 60 * 60_000;

/** The latest moment the daily time passed, in the machine's time zone. */
export function lastDue(now: DateTime.Utc, reviewTime: string, zone: DateTime.TimeZone) {
  const [hour = 0, minute = 0] = reviewTime.split(":").map(Number);
  const today = DateTime.setParts(DateTime.setZone(now, zone), {
    hour,
    minute,
    second: 0,
    millisecond: 0,
  });
  return DateTime.toEpochMillis(today) <= DateTime.toEpochMillis(now)
    ? today
    : DateTime.subtract(today, { days: 1 });
}

/**
 * Once a day, reads what the user typed and suggests what to remember. Nothing is kept until the
 * user says yes.
 */
export class LearningService extends Context.Service<
  LearningService,
  {
    readonly subscribe: () => Stream.Stream<LearningSnapshot, LearningError>;
    readonly decide: (input: LearningDecideInput) => Effect.Effect<void, LearningError>;
    readonly saveItem: (input: LearningSaveItemInput) => Effect.Effect<void, LearningError>;
    readonly deleteItem: (input: LearningItemInput) => Effect.Effect<void, LearningError>;
    /** Keeps an item that was asked about as unused. */
    readonly keepItem: (input: LearningItemInput) => Effect.Effect<void, LearningError>;
    readonly allowAgain: (input: LearningItemInput) => Effect.Effect<void, LearningError>;
    readonly forget: Effect.Effect<void, LearningError>;
    readonly configure: (input: LearningConfigureInput) => Effect.Effect<void, LearningError>;
    /** The scheduler's work: runs the daily check when its time has passed. */
    readonly runDue: Effect.Effect<void>;
  }
>()("t3/learning/LearningService") {}

const Review = Schema.Struct({
  /** Messages after this are still unread. */
  since: Schema.NullOr(Schema.String),
  lastReview: LearningSnapshot.fields.lastReview,
});
const encodeSettings = Schema.encodeEffect(Schema.fromJsonString(LearningSettings));
const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(LearningSettings));
const encodeReview = Schema.encodeEffect(Schema.fromJsonString(Review));
const decodeReview = Schema.decodeUnknownEffect(Schema.fromJsonString(Review));
const encodeProposal = Schema.encodeEffect(Schema.fromJsonString(LearningProposal));
const decodeProposal = Schema.decodeUnknownEffect(Schema.fromJsonString(LearningProposal));
const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredMessage));

const isLearningError = Schema.is(LearningError);
const failWith = (message: string) => (cause: unknown) =>
  isLearningError(cause) ? cause : new LearningError({ message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* LearnedStore.LearnedStore;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const projectService = yield* ProjectService.ProjectService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const scheduler = yield* Scheduler.Scheduler;

  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  let error: string | null = null;
  let retryAt = 0;

  const readState = Effect.fnUntraced(function* (key: "settings" | "review") {
    const rows = yield* sql<{ readonly value: string }>`
      SELECT value_json AS "value" FROM learning_state WHERE key = ${key}
    `;
    return rows[0]?.value;
  });
  const writeState = (key: "settings" | "review", value: string) => sql`
    INSERT INTO learning_state (key, value_json) VALUES (${key}, ${value})
    ON CONFLICT (key) DO UPDATE SET value_json = ${value}
  `;
  const settings = readState("settings").pipe(
    Effect.flatMap((json) =>
      json === undefined ? Effect.succeed(DEFAULT_SETTINGS) : decodeSettings(json),
    ),
  );
  const review = readState("review").pipe(
    Effect.flatMap((json) =>
      json === undefined
        ? Effect.succeed({ since: null, lastReview: null } satisfies typeof Review.Type)
        : decodeReview(json),
    ),
  );
  const saveReview = (next: typeof Review.Type) =>
    encodeReview(next).pipe(Effect.flatMap((json) => writeState("review", json)));

  const proposals = Effect.fnUntraced(function* (status: "waiting" | "rejected") {
    const rows = yield* sql<{ readonly value: string }>`
      SELECT proposal_json AS "value" FROM learning_proposals
      WHERE status = ${status} ORDER BY created_at DESC, proposal_id
    `;
    return yield* Effect.forEach(rows, ({ value }) => decodeProposal(value));
  });

  const snapshot = Effect.gen(function* () {
    const current = yield* settings;
    const items = yield* store.list;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const days = current.unusedAfterDays;
    return {
      settings: current,
      proposals: yield* proposals("waiting"),
      items,
      rejected: (yield* proposals("rejected")).map(({ id, kind, title }) => ({ id, kind, title })),
      unused:
        days === null
          ? []
          : items.flatMap((item) => {
              const last = Date.parse(item.lastUsedAt ?? item.learnedAt ?? "");
              return item.enabled && now - last > days * 86_400_000 ? [item.id] : [];
            }),
      lastReview: (yield* review).lastReview,
      error,
      directory: store.directory,
    } satisfies LearningSnapshot;
  }).pipe(
    NodeSqliteClient.readOnly,
    Effect.mapError(failWith("Couldn't read what was learned.")),
    Effect.withSpan("LearningService.snapshot"),
  );

  /** What the user typed after `since`, with secrets and pasted text removed. */
  const collect = Effect.fnUntraced(function* (since: string, skip: ReadonlyArray<string>) {
    const rows = yield* sql<{
      readonly threadId: string;
      readonly createdAt: string;
      readonly payload: string;
    }>`
      SELECT thread_id AS "threadId", created_at AS "createdAt", payload_json AS "payload"
      FROM orchestration_v2_projection_messages
      WHERE role = 'user' AND created_at > ${since}
      ORDER BY created_at
    `;
    // A task from a meeting carries other people's words, however it was sent.
    const fromMeetings = (yield* sql<{
      readonly what: string | null;
      readonly quote: string | null;
    }>`
      SELECT json_extract(task_json, '$.what') AS "what",
             json_extract(task_json, '$.quote') AS "quote"
      FROM meeting_tasks
    `)
      .flatMap(({ what, quote }) => [what, quote])
      .flatMap((text) => (text !== null && text.length > 20 ? [text] : []));
    const threads = new Map(
      (yield* projections.listActiveThreads()).map((thread) => [String(thread.id), thread]),
    );
    const projects = new Map(
      (yield* projectService.listShells()).map((project) => [String(project.id), project]),
    );
    const seen = new Set<string>();
    const messages: Array<LearnableMessage> = [];
    for (const row of rows) {
      const message = yield* decodeMessage(row.payload).pipe(Effect.option);
      if (message._tag === "None") continue;
      if (fromMeetings.some((text) => message.value.text.includes(text))) continue;
      const thread =
        threads.get(row.threadId) ??
        (yield* projections.getThreadRecords(ThreadId.make(row.threadId), []).pipe(
          Effect.option,
          Effect.map((found) => (found._tag === "Some" ? found.value.thread : undefined)),
        ));
      const project = thread === undefined ? undefined : projects.get(String(thread.projectId));
      if (project !== undefined && skip.includes(project.id)) continue;
      const text = learnableText(message.value);
      // A forked thread repeats its source's messages.
      if (text === "" || seen.has(`${row.createdAt}\n${text}`)) continue;
      seen.add(`${row.createdAt}\n${text}`);
      messages.push({
        text,
        threadTitle: thread?.title ?? "A conversation",
        projectTitle: project?.title ?? null,
        projectPath: project?.workspaceRoot ?? null,
        saidAt: row.createdAt,
      });
    }
    return messages;
  });

  const runReview = Effect.fnUntraced(function* (since: string) {
    const current = yield* settings;
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const messages = yield* collect(since, current.skipProjects);
    if (messages.length === 0) {
      yield* saveReview({ since: startedAt, lastReview: (yield* review).lastReview });
      return;
    }
    const context = {
      kept: yield* store.list,
      rejected: yield* proposals("rejected"),
      waiting: yield* proposals("waiting"),
    };
    const { defaultModelSelection, textGenerationModelSelection } =
      yield* settingsService.getSettings;
    const answer = yield* Effect.scoped(
      Effect.gen(function* () {
        // Providers run in a working directory; this call has no business in a checkout.
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "eir-learning-" });
        return yield* textGeneration.generateLearning({
          cwd,
          prompt: buildLearningPrompt(messages, context),
          modelSelection: defaultModelSelection ?? textGenerationModelSelection,
        });
      }),
    );
    const found = proposalsFrom(answer, messages, context, { now: startedAt });
    const rows = yield* Effect.forEach(found, (proposal) =>
      encodeProposal(proposal).pipe(Effect.map((json) => ({ id: proposal.id, json }))),
    );
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const { id, json } of rows) {
          yield* sql`
            INSERT INTO learning_proposals (proposal_id, status, created_at, proposal_json)
            VALUES (${id}, 'waiting', ${startedAt}, ${json})
            ON CONFLICT DO NOTHING
          `;
        }
        yield* saveReview({
          since: startedAt,
          lastReview: {
            at: startedAt,
            messages: messages.length,
            conversations: new Set(messages.map(({ threadTitle }) => threadTitle)).size,
          },
        });
      }),
    );
  });

  const runDue = Effect.gen(function* () {
    const current = yield* settings;
    if (!current.enabled) return;
    const now = yield* DateTime.now;
    const state = yield* review;
    // Nothing from before learning started is read.
    if (state.since === null) {
      yield* saveReview({ since: DateTime.formatIso(now), lastReview: null });
      return;
    }
    const due = lastDue(now, current.reviewTime, DateTime.zoneMakeLocal());
    if (Date.parse(state.since) >= DateTime.toEpochMillis(due)) return;
    if (DateTime.toEpochMillis(now) < retryAt) return;
    yield* runReview(state.since).pipe(
      Effect.tap(() => Effect.sync(() => (error = null))),
      Effect.catch((cause) => {
        error = "The daily check did not work. It tries again in an hour.";
        retryAt = DateTime.toEpochMillis(now) + RETRY_AFTER_MS;
        return Effect.logWarning("Couldn't run the daily learning check", { cause });
      }),
    );
    yield* changed;
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Couldn't run the daily learning check", { cause })),
    Effect.withSpan("LearningService.runDue"),
  );

  yield* scheduler.register("learning", runDue);

  const waitingProposal = Effect.fnUntraced(function* (id: string) {
    const found = (yield* proposals("waiting")).find((proposal) => proposal.id === id);
    if (found === undefined) {
      return yield* new LearningError({ message: "That suggestion was already answered." });
    }
    return found;
  });

  const decide: LearningService["Service"]["decide"] = Effect.fn("LearningService.decide")(
    function* ({ proposalId, decision, title, body }) {
      const proposal = yield* waitingProposal(proposalId);
      if (decision === "no") {
        yield* sql`
          UPDATE learning_proposals SET status = 'rejected' WHERE proposal_id = ${proposalId}
        `;
      } else {
        yield* store.create({
          kind: proposal.kind,
          title: title ?? proposal.title,
          body: body ?? proposal.body,
          project: proposal.project,
          enabled: true,
          learnedAt: DateTime.formatIso(yield* DateTime.now).slice(0, 10),
        });
        // The user chose the new one over the old one.
        if (proposal.conflictsWith !== null) yield* store.remove(proposal.conflictsWith.id);
        yield* sql`DELETE FROM learning_proposals WHERE proposal_id = ${proposalId}`;
      }
      yield* changed;
    },
    Effect.mapError(failWith("Couldn't save your answer.")),
  );

  const saveItem: LearningService["Service"]["saveItem"] = Effect.fn("LearningService.saveItem")(
    function* ({ id, ...patch }) {
      yield* store.update(id, patch);
      yield* changed;
    },
  );
  const deleteItem: LearningService["Service"]["deleteItem"] = Effect.fn(
    "LearningService.deleteItem",
  )(function* ({ id }) {
    yield* store.remove(id);
    yield* changed;
  });
  const keepItem: LearningService["Service"]["keepItem"] = Effect.fn("LearningService.keepItem")(
    function* ({ id }) {
      yield* store.touch(id);
      yield* changed;
    },
  );
  const allowAgain: LearningService["Service"]["allowAgain"] = Effect.fn(
    "LearningService.allowAgain",
  )(
    function* ({ id }) {
      yield* sql`
        DELETE FROM learning_proposals WHERE proposal_id = ${id} AND status = 'rejected'
      `;
      yield* changed;
    },
    Effect.mapError(failWith("Couldn't allow it again.")),
  );

  return LearningService.of({
    runDue,
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before reading so a change between the two is not lost.
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.concat(
            Stream.fromEffect(snapshot),
            Stream.merge(Stream.fromSubscription(subscription), store.changes).pipe(
              Stream.mapEffect(() => snapshot),
            ),
          );
        }),
      ),
    decide,
    saveItem,
    deleteItem,
    keepItem,
    allowAgain,
    forget: store.removeAll.pipe(
      Effect.andThen(sql`DELETE FROM learning_proposals`),
      Effect.andThen(changed),
      Effect.mapError(failWith("Couldn't forget everything.")),
    ),
    configure: Effect.fn("LearningService.configure")(
      function* (input) {
        const current = yield* settings;
        const next: LearningSettings = {
          enabled: input.enabled ?? current.enabled,
          reviewTime: input.reviewTime ?? current.reviewTime,
          skipProjects: input.skipProjects ?? current.skipProjects,
          unusedAfterDays:
            input.unusedAfterDays === undefined ? current.unusedAfterDays : input.unusedAfterDays,
        };
        yield* writeState("settings", yield* encodeSettings(next));
        // What was typed while learning was off stays unread.
        if (!current.enabled && next.enabled) {
          yield* saveReview({
            since: DateTime.formatIso(yield* DateTime.now),
            lastReview: (yield* review).lastReview,
          });
        }
        yield* changed;
      },
      Effect.mapError(failWith("Couldn't save the setting.")),
    ),
  });
});

export const layer = Layer.effect(LearningService, make);
