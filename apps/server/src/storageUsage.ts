import type { StorageUsage } from "@t3tools/contracts/storageUsage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import * as ProcessRunner from "./processRunner.ts";

export const readStorageUsage = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;

  /** Null where `du` is not there, as on Windows. */
  const size = Effect.fnUntraced(
    function* (paths: ReadonlyArray<string>) {
      const there = yield* Effect.filter(paths, (candidate) => fs.exists(candidate));
      if (there.length === 0) return 0;
      const result = yield* processes.run({
        command: "du",
        args: ["-sk", "--", ...there],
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
  const workspaces = yield* fs
    .readDirectory(config.worktreesDir)
    .pipe(Effect.orElseSucceed(() => []));

  return {
    items: [
      { kind: "workspaces", bytes: yield* size([config.worktreesDir]), count: workspaces.length },
      {
        kind: "history",
        bytes: yield* size([config.dbPath, `${config.dbPath}-wal`]),
        count: null,
      },
      { kind: "tools", bytes: yield* size([path.join(config.baseDir, "tools")]), count: null },
      {
        kind: "attachments",
        bytes: yield* size([config.attachmentsDir, config.browserArtifactsDir]),
        count: null,
      },
    ],
  } satisfies StorageUsage;
});
