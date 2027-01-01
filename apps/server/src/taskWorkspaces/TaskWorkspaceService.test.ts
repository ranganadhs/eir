import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  SourceControlProviderKind,
  SourceControlRepositoryError,
} from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskWorkspaceService from "./TaskWorkspaceService.ts";

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processes = yield* ProcessRunner.ProcessRunner;
    yield* processes.run({
      command: "git",
      args: ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      cwd,
    });
  });

/** Everything happens inside one temporary folder: the source repository and the workspaces. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "task-ws-" }));
  const source = path.join(temp, "store-front");
  yield* fs.makeDirectory(source);
  yield* git(source, "init", "-b", "main");
  yield* fs.writeFileString(path.join(source, "readme.md"), "hello\n");
  yield* git(source, "add", ".");
  yield* git(source, "commit", "-m", "first");
  return { fs, path, temp, source, base: path.join(temp, "work") };
});

const projects: Array<ProjectId> = [];

const layerFor = (base: string) =>
  TaskWorkspaceService.layer.pipe(
    Layer.provide([
      // Stands in for the real clone, which needs source control sign-ins to be set up.
      Layer.effect(
        SourceControlRepositoryService.SourceControlRepositoryService,
        Effect.gen(function* () {
          const processes = yield* ProcessRunner.ProcessRunner;
          const failure = (detail: string) =>
            new SourceControlRepositoryError({
              operation: "cloneRepository",
              provider: SourceControlProviderKind.make("unknown"),
              detail,
            });
          return SourceControlRepositoryService.SourceControlRepositoryService.of({
            // As the real one does, refuses a folder holding files that are not Git's.
            discardClone: () => Effect.fail(failure("The folder holds other files.")),
            cloneRepository: ({
              remoteUrl,
              destinationPath,
            }: {
              remoteUrl?: string | undefined;
              destinationPath: string;
            }) =>
              processes
                .run({ command: "git", args: ["clone", "--", remoteUrl!, destinationPath] })
                .pipe(
                  Effect.filterOrFail(({ code }) => code === 0),
                  Effect.mapError(() => failure("The repository could not be cloned.")),
                  Effect.as({ cwd: destinationPath, remoteUrl: remoteUrl!, repository: null }),
                ),
          } as unknown as SourceControlRepositoryService.SourceControlRepositoryService["Service"]);
        }),
      ),
      Layer.succeed(ProjectService.ProjectService, {
        create: ({ projectId }: { projectId: ProjectId }) =>
          Effect.sync(() => projects.push(projectId)),
        delete: () => Effect.void,
      } as unknown as ProjectService.ProjectService["Service"]),
      Layer.succeed(ProjectionStore.ProjectionStoreV2, {
        listActiveThreads: () => Effect.succeed([]),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      ServerSettings.layerTest({ addProjectBaseDirectory: base }),
    ]),
    Layer.provideMerge(Sqlite.layerMemory),
  );

const layerBase = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ProcessRunner.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "task-ws-config-" })),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layerBase)("TaskWorkspaceService", (it) => {
  it.effect("clones into a new folder and removes it only when nothing would be lost", () =>
    Effect.gen(function* () {
      const { fs, path, source, base } = yield* setup;
      // A folder that was already there is never taken over.
      yield* fs.makeDirectory(path.join(base, "fix-login-bug"), { recursive: true });
      yield* Effect.gen(function* () {
        const service = yield* TaskWorkspaceService.TaskWorkspaceService;
        const created = yield* service.create({
          title: "Fix: login bug!",
          repositories: [{ source }],
        });
        assert.strictEqual(created.status, "ready");
        assert.strictEqual(created.path, path.join(base, "fix-login-bug-2"));
        assert.isNotNull(created.projectId);
        const checkout = path.join(created.path, "store-front");
        const plan = () => service.prepareCleanup(created.id);
        assert.deepStrictEqual((yield* plan()).blockers, []);

        yield* fs.writeFileString(path.join(checkout, "new.txt"), "work\n");
        assert.match((yield* plan()).blockers.join(), /uncommitted/);
        yield* git(checkout, "add", ".");
        yield* git(checkout, "commit", "-m", "work");
        const unpushed = yield* plan();
        assert.match(unpushed.blockers.join(), /not pushed/);
        const refused = yield* Effect.flip(
          service.cleanup({ workspaceId: created.id, entries: unpushed.entries }),
        );
        assert.match(refused.message, /not pushed/);
        assert.isTrue(yield* fs.exists(checkout));

        // Stashed work counts too.
        yield* git(checkout, "reset", "--hard", "origin/main");
        yield* fs.writeFileString(path.join(checkout, "readme.md"), "changed\n");
        yield* git(checkout, "stash");
        assert.match((yield* plan()).blockers.join(), /stashed/);
        yield* git(checkout, "stash", "drop");

        const clean = yield* plan();
        assert.deepStrictEqual(clean.blockers, []);
        // A file that appeared after the user looked stops the removal.
        yield* fs.writeFileString(path.join(created.path, "notes.md"), "later\n");
        yield* Effect.flip(service.cleanup({ workspaceId: created.id, entries: clean.entries }));
        const seen = yield* plan();
        assert.include(seen.entries, "notes.md");
        yield* service.cleanup({ workspaceId: created.id, entries: seen.entries });
        assert.isFalse(yield* fs.exists(created.path));
        assert.isTrue(yield* fs.exists(path.join(base, "fix-login-bug")));
        assert.deepStrictEqual((yield* service.list).workspaces, []);
      }).pipe(Effect.provide(layerFor(base)));
    }),
  );

  it.effect("keeps a failed clone and picks it up on retry", () =>
    Effect.gen(function* () {
      const { fs, path, temp, source, base } = yield* setup;
      const later = path.join(temp, "later");
      yield* Effect.gen(function* () {
        const service = yield* TaskWorkspaceService.TaskWorkspaceService;
        const failed = yield* service.create({
          title: "Two repositories",
          repositories: [{ source }, { source: later }],
        });
        assert.deepStrictEqual(
          [failed.status, failed.projectId, ...failed.repositories.map(({ status }) => status)],
          ["failed", null, "ready", "failed"],
        );
        // A folder holding files Git did not put there is left alone.
        yield* fs.makeDirectory(path.join(failed.path, "later"), { recursive: true });
        yield* fs.writeFileString(path.join(failed.path, "later", "mine.txt"), "keep\n");
        yield* git(temp, "clone", source, later);
        const refused = yield* service.retry(failed.id);
        assert.strictEqual(refused.status, "failed");
        assert.isTrue(yield* fs.exists(path.join(failed.path, "later", "mine.txt")));

        yield* fs.remove(path.join(failed.path, "later"), { recursive: true });
        const retried = yield* service.retry(failed.id);
        assert.strictEqual(retried.status, "ready");
        assert.isNotNull(retried.projectId);
      }).pipe(Effect.provide(layerFor(base)));
    }),
  );
});
