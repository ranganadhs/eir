import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SourceControlRepositoryError } from "@t3tools/contracts/sourceControl";
import {
  type TaskRepository,
  TaskRepository as TaskRepositorySchema,
  type TaskWorkspace,
  type TaskWorkspaceCleanupInput,
  type TaskWorkspaceCleanupPlan,
  type TaskWorkspaceCreateInput,
  TaskWorkspaceId,
  type TaskWorkspaceMeasurement,
  TaskWorkspacesError,
  type TaskWorkspacesSnapshot,
} from "@t3tools/contracts/taskWorkspaces";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { repositoryFolderName, workspaceSlug } from "./folderName.ts";
import { inspectWorkspace, MARKER_FILE, type WorkspaceInspection } from "./inspectWorkspace.ts";

/** Used when no workspace folder is set. */
const DEFAULT_FOLDER = "work";
const MAX_SLUG_TRIES = 100;

const Record = Schema.Struct({
  id: TaskWorkspaceId,
  slug: Schema.String,
  title: Schema.String,
  path: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  status: Schema.Literals(["cloning", "ready", "failed"]),
  error: Schema.NullOr(Schema.String),
  repositories: Schema.Array(
    Schema.Struct({
      ...TaskRepositorySchema.fields,
      /** Commits the clone already held that no remote branch reaches, such as under a tag. */
      clonedCommits: Schema.Array(Schema.String),
    }),
  ),
  createdAt: Schema.String,
});
type Record = typeof Record.Type;
const RecordJson = Schema.fromJsonString(Record);
const encodeRecord = Schema.encodeSync(RecordJson);
const decodeRecord = Schema.decodeUnknownEffect(RecordJson);

const isRepositoryError = Schema.is(SourceControlRepositoryError);
const isTaskWorkspacesError = Schema.is(TaskWorkspacesError);

const fail = (message: string) => Effect.fail(new TaskWorkspacesError({ message }));

/**
 * One folder per task with its own clones, made a project once all are there. `create` returns when
 * cloning ends (a failed clone is status "failed", not a failed effect), for callers such as a task
 * queue. Interrupting the caller does not stop the clones.
 */
export class TaskWorkspaceService extends Context.Service<
  TaskWorkspaceService,
  {
    readonly create: (
      input: TaskWorkspaceCreateInput,
    ) => Effect.Effect<TaskWorkspace, TaskWorkspacesError>;
    /** As `create`, but returns as soon as the folder exists. */
    readonly start: (
      input: TaskWorkspaceCreateInput,
    ) => Effect.Effect<TaskWorkspace, TaskWorkspacesError>;
    readonly retry: (id: TaskWorkspaceId) => Effect.Effect<TaskWorkspace, TaskWorkspacesError>;
    /** As `retry`, but returns once the cloning has started again. */
    readonly startRetry: (id: TaskWorkspaceId) => Effect.Effect<void, TaskWorkspacesError>;
    /** Looks at every folder again. */
    readonly list: Effect.Effect<TaskWorkspacesSnapshot, TaskWorkspacesError>;
    readonly subscribe: () => Stream.Stream<TaskWorkspacesSnapshot, TaskWorkspacesError>;
    readonly prepareCleanup: (
      id: TaskWorkspaceId,
    ) => Effect.Effect<TaskWorkspaceCleanupPlan, TaskWorkspacesError>;
    /** Deletes the folder. Only ever called for a plan the user was shown and said yes to. */
    readonly cleanup: (
      input: TaskWorkspaceCleanupInput,
    ) => Effect.Effect<void, TaskWorkspacesError>;
  }
>()("t3/taskWorkspaces/TaskWorkspaceService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const processes = yield* ProcessRunner.ProcessRunner;
  const repositories = yield* SourceControlRepositoryService.SourceControlRepositoryService;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;

  const changes = yield* PubSub.sliding<void>(1);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const measurements = new Map<TaskWorkspaceId, TaskWorkspaceMeasurement>();
  const fibers = yield* FiberMap.make<TaskWorkspaceId, void, never>();
  // Starting, retrying and removing each change what is on disk; they take turns.
  const lock = yield* Semaphore.make(1);

  const stored = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new TaskWorkspacesError({
            message: isTaskWorkspacesError(cause)
              ? cause.message
              : "The list of workspaces could not be read or saved.",
          }),
      ),
    );

  const allRecords = stored(
    sql<{ readonly record: string }>`
      SELECT record_json AS "record" FROM task_workspaces ORDER BY created_at DESC, workspace_id
    `.pipe(Effect.flatMap(Effect.forEach((row) => decodeRecord(row.record)))),
  );
  const findRecord = Effect.fn("TaskWorkspaceService.findRecord")(function* (id: TaskWorkspaceId) {
    const record = (yield* allRecords).find((candidate) => candidate.id === id);
    return record ?? (yield* fail("That workspace is no longer in the list."));
  });
  const save = (record: Record) =>
    stored(
      sql`
        INSERT INTO task_workspaces (workspace_id, created_at, record_json)
        VALUES (${record.id}, ${record.createdAt}, ${encodeRecord(record)})
        ON CONFLICT (workspace_id) DO UPDATE SET record_json = excluded.record_json
      `,
    ).pipe(Effect.andThen(changed));
  const forget = (id: TaskWorkspaceId) =>
    stored(sql`DELETE FROM task_workspaces WHERE workspace_id = ${id}`).pipe(
      Effect.andThen(Effect.sync(() => measurements.delete(id))),
      Effect.andThen(changed),
    );

  const baseDirectory = Effect.gen(function* () {
    const configured = (yield* stored(settings.getSettings)).addProjectBaseDirectory.trim();
    const home = yield* HostProcess.HomeDirectory;
    return path.resolve(home, expandHomePath(configured || DEFAULT_FOLDER, home));
  });

  // The user's threads say when a workspace was last used and whether its work is over.
  const usage = Effect.fn("TaskWorkspaceService.usage")(function* (record: Record) {
    if (record.projectId === null) {
      return { lastUsedAt: record.createdAt, settled: false, busy: false };
    }
    const [active, archived, live] = yield* stored(
      Effect.all([
        threads.listActiveThreads(record.projectId),
        threads.listActiveThreads(record.projectId, false, undefined, true),
        threads.listActiveThreads(record.projectId, true),
      ]),
    );
    const all = [...active, ...archived];
    const lastUsed = Math.max(
      Date.parse(record.createdAt),
      ...all.map((thread) => DateTime.toEpochMillis(thread.updatedAt)),
    );
    return {
      lastUsedAt: DateTime.formatIso(DateTime.makeUnsafe(lastUsed)),
      settled:
        all.length > 0 &&
        all.every(
          (thread) =>
            thread.settledOverride === "settled" ||
            (thread.settledOverride !== "active" && thread.settledAt !== null),
        ),
      busy: live.length > 0,
    };
  });

  const toWorkspace = Effect.fn("TaskWorkspaceService.toWorkspace")(function* (record: Record) {
    const present = yield* fs.exists(record.path).pipe(Effect.orElseSucceed(() => true));
    return {
      ...record,
      status: present ? record.status : ("missing" as const),
      repositories: record.repositories.map(
        ({ clonedCommits: _, ...repository }): TaskRepository => repository,
      ),
      ...(yield* usage(record)),
      measurement: measurements.get(record.id) ?? null,
    } satisfies TaskWorkspace;
  });

  const snapshot = Effect.gen(function* () {
    return {
      baseDirectory: yield* baseDirectory,
      workspaces: yield* Effect.forEach(yield* allRecords, toWorkspace),
    } satisfies TaskWorkspacesSnapshot;
  });

  const inspect = (record: Record) =>
    inspectWorkspace(
      record.path,
      new Map(
        record.repositories.map((repository) => [
          repository.name,
          new Set(repository.clonedCommits),
        ]),
      ),
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
    );

  /** Disk use of each path in bytes; null where `du` is not there, as on Windows. */
  const sizes = Effect.fn("TaskWorkspaceService.sizes")(
    function* (paths: ReadonlyArray<string>) {
      if (paths.length === 0) return 0;
      const result = yield* processes.run({
        command: "du",
        args: ["-sk", "--", ...paths],
        timeout: "60 seconds",
        outputMode: "truncate",
      });
      const kib = result.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => Number.parseInt(line, 10));
      return kib.length === 0 || kib.some(Number.isNaN)
        ? null
        : kib.reduce((sum, value) => sum + value, 0) * 1024;
    },
    Effect.orElseSucceed(() => null),
  );

  const measurementOf = (inspection: WorkspaceInspection, bytes: number | null) => ({
    bytes,
    checkouts: inspection.checkouts.map(({ ignored: _, ...checkout }) => checkout),
    problems: inspection.problems,
  });

  const measure = Effect.fn("TaskWorkspaceService.measure")(
    function* (record: Record) {
      if (record.status === "cloning" || !(yield* fs.exists(record.path))) {
        measurements.delete(record.id);
        return;
      }
      measurements.set(
        record.id,
        measurementOf(yield* inspect(record), yield* sizes([record.path])),
      );
    },
    Effect.ignore({ log: true }),
  );

  const refresh = allRecords.pipe(
    Effect.flatMap(Effect.forEach(measure, { concurrency: 2, discard: true })),
  );

  const registerProject = Effect.fn("TaskWorkspaceService.registerProject")(function* (
    record: Record,
  ) {
    const projectId = ProjectId.make(record.id);
    // A refused command id stays refused, so every attempt gets its own.
    const attempt = DateTime.toEpochMillis(yield* DateTime.now);
    yield* projects
      .create({
        commandId: CommandId.make(`task-workspace:${record.id}:${attempt}`),
        projectId,
        title: record.title,
        workspaceRoot: record.path,
      })
      .pipe(
        Effect.tapError((cause) => Effect.logWarning("Workspace project not added", { cause })),
        Effect.mapError(
          () => new TaskWorkspacesError({ message: "The folder could not be added as a project." }),
        ),
      );
    return projectId;
  });

  /** Whether a folder left by an interrupted clone holds only what Git put there. */
  const clearPartialClone = Effect.fn("TaskWorkspaceService.clearPartialClone")(function* (
    destination: string,
  ) {
    const names = yield* fs
      .readDirectory(destination)
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    if (names.length === 0) return "clone" as const;
    const run = (args: ReadonlyArray<string>) =>
      git.execute({
        operation: "taskWorkspaces.partialClone",
        cwd: destination,
        args,
        allowNonZeroExit: true,
        maxOutputBytes: 1024 * 1024,
        appendTruncationMarker: true,
      });
    if (names.includes(".git") && (yield* run(["rev-parse", "--verify", "HEAD"])).exitCode === 0) {
      const status = (yield* run(["status", "--porcelain=v1"])).stdout;
      if (status === "") return "adopt" as const;
      // Added or edited files are work; a half checkout only misses files.
      if (status.split("\n").some((line) => line !== "" && !/^( D|D )/.test(line))) {
        return yield* fail("The folder holds changes. Move them somewhere else, then try again.");
      }
    }
    yield* repositories.discardClone(destination);
    return "clone" as const;
  });

  const cloneOne = Effect.fn("TaskWorkspaceService.cloneOne")(function* (
    record: Record,
    repository: Record["repositories"][number],
  ) {
    const destination = path.join(record.path, repository.name);
    if ((yield* clearPartialClone(destination)) === "clone") {
      yield* repositories.cloneRepository({
        remoteUrl: repository.source,
        destinationPath: destination,
      });
      // A clone of an empty repository has no commit to branch from, which is fine.
      yield* git.execute({
        operation: "taskWorkspaces.branch",
        cwd: destination,
        args: ["switch", "-c", record.slug],
        allowNonZeroExit: true,
      });
    }
    const orphans = yield* git.execute({
      operation: "taskWorkspaces.clonedCommits",
      cwd: destination,
      args: ["rev-list", "--tags", "--not", "--remotes"],
      maxOutputBytes: 1024 * 1024,
      appendTruncationMarker: true,
    });
    return orphans.stdout.split("\n").filter((line) => /^[0-9a-f]{40,}$/.test(line));
  });

  const cloneFailure = (error: unknown) =>
    isRepositoryError(error)
      ? error.detail
      : isTaskWorkspacesError(error)
        ? error.message
        : "The repository could not be cloned.";

  const cloneAll = Effect.fn("TaskWorkspaceService.cloneAll")(function* (initial: Record) {
    let record = initial;
    const update = (name: string, patch: Partial<Record["repositories"][number]>) => {
      record = {
        ...record,
        repositories: record.repositories.map((repository) =>
          repository.name === name ? { ...repository, ...patch } : repository,
        ),
      };
      return save(record);
    };
    for (const repository of record.repositories) {
      if (repository.status === "ready") continue;
      yield* update(repository.name, { status: "cloning", error: null });
      yield* cloneOne(record, repository).pipe(
        // A bug must still leave a state the user can retry.
        Effect.catchDefect((defect) =>
          Effect.logWarning("Cloning stopped unexpectedly", { defect }).pipe(
            Effect.andThen(Effect.fail("unexpected")),
          ),
        ),
        Effect.matchEffect({
          onSuccess: (clonedCommits) => update(repository.name, { status: "ready", clonedCommits }),
          onFailure: (error) =>
            update(repository.name, { status: "failed", error: cloneFailure(error) }),
        }),
      );
    }
    const failed = record.repositories.find((repository) => repository.status === "failed");
    if (failed) {
      record = { ...record, status: "failed", error: `${failed.name}: ${failed.error}` };
    } else {
      record = yield* registerProject(record).pipe(
        Effect.map((projectId): Record => ({ ...record, projectId, status: "ready", error: null })),
        Effect.catch((error) =>
          Effect.succeed<Record>({ ...record, status: "failed", error: error.message }),
        ),
      );
    }
    yield* save(record);
    yield* measure(record);
    yield* changed;
  });

  const launch = (record: Record) =>
    FiberMap.run(fibers, record.id, cloneAll(record).pipe(Effect.ignoreCause({ log: true })));

  const finished = Effect.fn("TaskWorkspaceService.finished")(function* (
    id: TaskWorkspaceId,
    fiber: Fiber.Fiber<void>,
  ) {
    yield* Fiber.await(fiber);
    return yield* toWorkspace(yield* findRecord(id));
  });

  const prepareRepositories = Effect.fn("TaskWorkspaceService.prepareRepositories")(function* (
    input: TaskWorkspaceCreateInput["repositories"],
  ) {
    const taken = new Set<string>();
    const prepared: Array<Record["repositories"][number]> = [];
    for (const { source, name } of input) {
      // The address is saved and shown, so it must not carry a password.
      if (/^[a-z][a-z0-9+.-]*:\/\/[^/@]*:[^/@]*@/i.test(source)) {
        return yield* fail("Remove the password or token from the address.");
      }
      const base = repositoryFolderName(name ?? source);
      let folder = base;
      for (let next = 2; taken.has(folder.toLowerCase()); next++) folder = `${base}-${next}`;
      taken.add(folder.toLowerCase());
      prepared.push({
        name: folder,
        source,
        status: "waiting",
        error: null,
        clonedCommits: [],
      });
    }
    return prepared;
  });

  /** Makes a new folder, never taking one that exists. */
  const makeFolder = Effect.fn("TaskWorkspaceService.makeFolder")(function* (title: string) {
    const base = yield* baseDirectory;
    yield* fs
      .makeDirectory(base, { recursive: true })
      .pipe(Effect.catch(() => fail(`The folder ${base} could not be made.`)));
    const slug = workspaceSlug(title);
    for (let next = 1; next <= MAX_SLUG_TRIES; next++) {
      const candidate = next === 1 ? slug : `${slug}-${next}`;
      const folder = path.join(base, candidate);
      const made = yield* fs.makeDirectory(folder).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.catch(() => fail(`A folder could not be made in ${base}.`)),
      );
      if (made) return { slug: candidate, folder };
    }
    return yield* fail(`There are too many folders named ${slug}.`);
  });

  const begin = Effect.fn("TaskWorkspaceService.begin")(function* (
    input: TaskWorkspaceCreateInput,
  ) {
    const prepared = yield* prepareRepositories(input.repositories);
    const { slug, folder } = yield* makeFolder(input.title);
    const now = yield* DateTime.now;
    const id = TaskWorkspaceId.make(`task:${slug}:${DateTime.toEpochMillis(now)}`);
    yield* fs
      .writeFileString(path.join(folder, MARKER_FILE), id)
      .pipe(Effect.catch(() => fail(`Nothing could be written in ${folder}.`)));
    const record: Record = {
      id,
      slug,
      title: input.title,
      path: folder,
      projectId: null,
      status: "cloning",
      error: null,
      repositories: prepared,
      createdAt: DateTime.formatIso(now),
    };
    yield* save(record);
    const fiber = yield* launch(record);
    return { record, fiber };
  }, lock.withPermits(1));

  const beginRetry = Effect.fn("TaskWorkspaceService.beginRetry")(function* (id: TaskWorkspaceId) {
    const record = yield* findRecord(id);
    const running = yield* FiberMap.get(fibers, id);
    if (Option.isSome(running)) return running.value;
    if (record.status !== "failed") return yield* fail("There is nothing to try again.");
    if (!(yield* fs.exists(record.path).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* fail("The folder is gone. Make a new workspace.");
    }
    const next: Record = { ...record, status: "cloning", error: null };
    yield* save(next);
    return yield* launch(next);
  }, lock.withPermits(1));

  const check = Effect.fn("TaskWorkspaceService.check")(function* (record: Record) {
    const marker = yield* fs
      .readFileString(path.join(record.path, MARKER_FILE))
      .pipe(Effect.orElseSucceed(() => ""));
    const linked = yield* fs.readLink(record.path).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    const blockers: Array<string> = [];
    if (linked || marker.trim() !== record.id) {
      blockers.push("This is not the folder that was made for this workspace.");
    }
    if (record.status === "cloning") blockers.push("It is still being cloned.");
    if ((yield* usage(record)).busy) blockers.push("An agent is still working in it.");
    const inspection = yield* inspect(record);
    for (const checkout of inspection.checkouts) {
      const label = checkout.name || record.slug;
      if (checkout.changedFiles > 0) {
        blockers.push(`${label} has uncommitted changes (${checkout.changedFiles}).`);
      }
      if (checkout.unpushedCommits > 0) {
        blockers.push(`${label} has commits that were not pushed (${checkout.unpushedCommits}).`);
      }
    }
    blockers.push(...inspection.problems);
    const entries = (yield* fs
      .readDirectory(record.path)
      .pipe(Effect.catch(() => fail("The folder could not be read.")))).toSorted();
    const bytes = yield* sizes([record.path]);
    measurements.set(record.id, measurementOf(inspection, bytes));
    return {
      workspaceId: record.id,
      path: record.path,
      entries,
      ignored: inspection.checkouts.flatMap((checkout) => checkout.ignored),
      bytes,
      blockers,
    } satisfies TaskWorkspaceCleanupPlan;
  });

  const prepareCleanup = Effect.fn("TaskWorkspaceService.prepareCleanup")(function* (
    id: TaskWorkspaceId,
  ) {
    const record = yield* findRecord(id);
    if (!(yield* fs.exists(record.path).pipe(Effect.orElseSucceed(() => true)))) {
      return {
        workspaceId: id,
        path: record.path,
        entries: [],
        ignored: [],
        bytes: 0,
        blockers: [],
      } satisfies TaskWorkspaceCleanupPlan;
    }
    const plan = yield* check(record);
    yield* changed;
    return plan;
  });

  const cleanup = Effect.fn("TaskWorkspaceService.cleanup")(function* (
    input: TaskWorkspaceCleanupInput,
  ) {
    const record = yield* findRecord(input.workspaceId);
    if (yield* fs.exists(record.path).pipe(Effect.orElseSucceed(() => true))) {
      const plan = yield* check(record);
      if (plan.blockers.length > 0) return yield* fail(plan.blockers.join(" "));
      const shown = new Set(input.entries);
      if (plan.entries.length !== shown.size || plan.entries.some((entry) => !shown.has(entry))) {
        return yield* fail("The folder changed since you looked. Check it again.");
      }
      yield* fs
        .remove(record.path, { recursive: true })
        .pipe(Effect.catch(() => fail("The folder could not be removed completely.")));
    }
    yield* forget(record.id);
    if (record.projectId !== null) {
      // A project that still has threads is kept, so their history stays.
      yield* projects
        .delete({
          commandId: CommandId.make(`task-workspace-remove:${record.id}`),
          projectId: record.projectId,
        })
        .pipe(Effect.ignore);
    }
  }, lock.withPermits(1));

  // Clones do not outlive the server: what was cloning when it stopped has failed.
  yield* Effect.forEach(
    (yield* allRecords).filter((record) => record.status === "cloning"),
    (record) =>
      save({
        ...record,
        status: "failed",
        error: "Eir stopped while cloning.",
        repositories: record.repositories.map((repository) =>
          repository.status === "ready"
            ? repository
            : { ...repository, status: "failed" as const, error: "Eir stopped while cloning." },
        ),
      }),
    { discard: true },
  );

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        yield* refresh.pipe(
          Effect.andThen(changed),
          Effect.ignore({ log: true }),
          Effect.forkScoped,
        );
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => snapshot)),
        );
      }),
    );

  const start = Effect.fn("TaskWorkspaceService.start")(function* (
    input: TaskWorkspaceCreateInput,
  ) {
    const { record } = yield* begin(input);
    return yield* toWorkspace(record);
  });
  const create = Effect.fn("TaskWorkspaceService.create")(function* (
    input: TaskWorkspaceCreateInput,
  ) {
    const { record, fiber } = yield* begin(input);
    return yield* finished(record.id, fiber);
  });
  const retry = Effect.fn("TaskWorkspaceService.retry")(function* (id: TaskWorkspaceId) {
    return yield* finished(id, yield* beginRetry(id));
  });
  const startRetry = Effect.fn("TaskWorkspaceService.startRetry")(function* (id: TaskWorkspaceId) {
    yield* beginRetry(id);
  });

  return TaskWorkspaceService.of({
    start,
    create,
    retry,
    startRetry,
    list: refresh.pipe(Effect.andThen(snapshot)),
    subscribe,
    prepareCleanup,
    cleanup,
  });
});

export const layer = Layer.effect(TaskWorkspaceService, make);
