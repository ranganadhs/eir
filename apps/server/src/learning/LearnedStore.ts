import type { LearnedItem, LearningKind } from "@t3tools/contracts/learning";
import { LearningError } from "@t3tools/contracts/learning";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { learnedText, parseLearnedFile, renderLearnedFile } from "./learnedFiles.ts";

const FOLDERS = {
  behaviour: "behaviours",
  rule: "project-rules",
  skill: "skills",
} satisfies Record<LearningKind, string>;

export type LearnedFile = Omit<LearnedItem, "usedCount" | "lastUsedAt">;

/**
 * The kept behaviours, project rules and skills. The Markdown files are the only copy and are read
 * each time, so hand edits count from the next turn.
 */
export class LearnedStore extends Context.Service<
  LearnedStore,
  {
    readonly directory: string;
    readonly list: Effect.Effect<ReadonlyArray<LearnedItem>>;
    readonly create: (input: Omit<LearnedFile, "id">) => Effect.Effect<string, LearningError>;
    readonly update: (
      id: string,
      patch: Pick<LearnedFile, "title" | "body" | "enabled">,
    ) => Effect.Effect<void, LearningError>;
    readonly remove: (id: string) => Effect.Effect<void, LearningError>;
    readonly removeAll: Effect.Effect<void, LearningError>;
    /** Marks an item as used now, without counting a session. */
    readonly touch: (id: string) => Effect.Effect<void, LearningError>;
    /** Fires when a file changes, also by hand. */
    readonly changes: Stream.Stream<void>;
    /**
     * The text to put before a turn, empty when nothing is kept or the session already has it.
     * Run `sent` once the provider accepted the turn.
     */
    readonly forTurn: (input: {
      readonly sessionKey: string;
      readonly nativeThreadId: string | null;
      readonly hasHistory: boolean;
      readonly projectNames: ReadonlyArray<string>;
    }) => Effect.Effect<{ readonly text: string; readonly sent: Effect.Effect<void> }>;
  }
>()("t3/learning/LearnedStore") {}

const failWith = (message: string) => (cause: unknown) => new LearningError({ message, cause });

const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "item";

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const directory = path.join(stateDir, "learning");
  const folders = Object.values(FOLDERS).map((folder) => path.join(directory, folder));
  yield* Effect.forEach(
    folders,
    (folder) => fileSystem.makeDirectory(folder, { recursive: true }),
    { discard: true },
  ).pipe(
    Effect.catch((cause) => Effect.logWarning("Couldn't make the learning folder", { cause })),
  );

  /** Refuses anything that is not a Markdown file directly in one of the three folders. */
  const fileFor = Effect.fnUntraced(function* (id: string) {
    const [folder, name, ...rest] = id.split("/");
    const known = Object.values(FOLDERS).find((candidate) => candidate === folder);
    if (
      known === undefined ||
      name === undefined ||
      rest.length > 0 ||
      !/^[^\\]+\.md$/.test(name)
    ) {
      return yield* new LearningError({ message: "That is not a learned item." });
    }
    return path.join(directory, known, name);
  });

  const readFolder = Effect.fnUntraced(function* (kind: LearningKind) {
    const folder = path.join(directory, FOLDERS[kind]);
    const names = yield* fileSystem
      .readDirectory(folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const found: Array<LearnedFile> = [];
    for (const name of names.filter((entry) => entry.endsWith(".md")).toSorted()) {
      // One unreadable file must not hide the rest.
      const text = yield* fileSystem
        .readFileString(path.join(folder, name))
        .pipe(Effect.orElseSucceed(() => null));
      if (text === null) continue;
      found.push({ id: `${FOLDERS[kind]}/${name}`, kind, ...parseLearnedFile(text, name) });
    }
    return found;
  });
  const files: Effect.Effect<ReadonlyArray<LearnedFile>> = Effect.forEach(
    ["behaviour", "rule", "skill"] as const,
    readFolder,
  ).pipe(Effect.map((found) => found.flat()));

  const usage = sql<{
    readonly itemId: string;
    readonly count: number;
    readonly lastUsedAt: string;
  }>`SELECT item_id AS "itemId", count, last_used_at AS "lastUsedAt" FROM learning_usage`.pipe(
    Effect.orElseSucceed(() => []),
    Effect.map((rows) => new Map(rows.map((row) => [row.itemId, row]))),
  );

  const list = Effect.gen(function* () {
    const used = yield* usage;
    return (yield* files).map((file): LearnedItem => ({
      ...file,
      usedCount: used.get(file.id)?.count ?? 0,
      lastUsedAt: used.get(file.id)?.lastUsedAt ?? null,
    }));
  });

  const write = (id: string, file: Omit<LearnedFile, "id" | "kind">) =>
    fileFor(id).pipe(
      Effect.flatMap((target) =>
        fileSystem
          .writeFileString(target, renderLearnedFile(file))
          .pipe(Effect.mapError(failWith("Couldn't save the file."))),
      ),
    );

  const recordUse = Effect.fnUntraced(function* (ids: ReadonlyArray<string>, count: number) {
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const id of ids) {
      yield* sql`
        INSERT INTO learning_usage (item_id, count, last_used_at) VALUES (${id}, ${count}, ${now})
        ON CONFLICT (item_id) DO UPDATE SET count = count + ${count}, last_used_at = ${now}
      `;
    }
  });

  // What each live session was last given. Lost on restart, which only sends it once more.
  const given = new Map<
    string,
    { readonly nativeThreadId: string | null; readonly text: string }
  >();

  return LearnedStore.of({
    directory,
    list,
    create: Effect.fn("LearnedStore.create")(function* ({ kind, ...file }) {
      const taken = new Set((yield* files).map(({ id }) => id));
      const base = `${FOLDERS[kind]}/${slugOf(file.title)}`;
      let id = `${base}.md`;
      for (let number = 2; taken.has(id); number += 1) id = `${base}-${number}.md`;
      yield* write(id, file);
      return id;
    }),
    update: Effect.fn("LearnedStore.update")(function* (id, patch) {
      const current = (yield* files).find((file) => file.id === id);
      if (current === undefined) {
        return yield* new LearningError({ message: "That item is no longer here." });
      }
      yield* write(id, { ...current, ...patch });
    }),
    remove: Effect.fn("LearnedStore.remove")(function* (id) {
      const target = yield* fileFor(id);
      yield* fileSystem
        .remove(target, { force: true })
        .pipe(Effect.mapError(failWith("Couldn't delete the file.")));
      yield* sql`DELETE FROM learning_usage WHERE item_id = ${id}`.pipe(
        Effect.mapError(failWith("Couldn't delete the item.")),
      );
    }),
    removeAll: Effect.gen(function* () {
      for (const { id } of yield* files) {
        yield* fileSystem.remove(path.join(directory, ...id.split("/")), { force: true });
      }
      yield* sql`DELETE FROM learning_usage`;
    }).pipe(Effect.mapError(failWith("Couldn't delete everything."))),
    touch: Effect.fn("LearnedStore.touch")(
      function* (id) {
        yield* recordUse([id], 0);
      },
      Effect.mapError(failWith("Couldn't keep the item.")),
    ),
    changes: Stream.mergeAll(
      folders.map((folder) => fileSystem.watch(folder).pipe(Stream.catchCause(() => Stream.empty))),
      { concurrency: "unbounded" },
    ).pipe(Stream.map(() => undefined)),
    forTurn: Effect.fn("LearnedStore.forTurn")(function* (input) {
      const { text, ids } = learnedText(yield* files, input.projectNames);
      const last = given.get(input.sessionKey);
      const sameSession =
        last !== undefined &&
        input.hasHistory &&
        (last.nativeThreadId === null || last.nativeThreadId === input.nativeThreadId);
      if (sameSession && last.text === text) return { text: "", sent: Effect.void };
      // A session that had items must hear that they are gone.
      const dropped = sameSession && last.text !== "" && text === "";
      return {
        text: dropped
          ? "<learned_preferences>\nThe earlier learned preferences no longer apply.\n</learned_preferences>"
          : text,
        sent: Effect.suspend(() => {
          given.set(input.sessionKey, { nativeThreadId: input.nativeThreadId, text });
          return recordUse(ids, 1).pipe(
            Effect.catch((cause) => Effect.logWarning("Couldn't count learned items", { cause })),
          );
        }),
      };
    }),
  });
});

export const layer = Layer.effect(LearnedStore, make);
