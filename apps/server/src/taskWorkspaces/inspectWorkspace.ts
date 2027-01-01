import type { TaskWorkspaceCheckout } from "@t3tools/contracts/taskWorkspaces";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/** Written into every folder this feature creates; only a folder holding its own id is removed. */
export const MARKER_FILE = ".eir-workspace";

const IGNORED_LISTED = 50;

export interface CheckoutInspection extends TaskWorkspaceCheckout {
  readonly ignored: ReadonlyArray<string>;
}

export interface WorkspaceInspection {
  readonly checkouts: ReadonlyArray<CheckoutInspection>;
  /** Anything that could not be proven safe to delete. */
  readonly problems: ReadonlyArray<string>;
}

/**
 * Looks at every repository under `root` and reports work that exists only here. It errs towards
 * reporting a problem: whatever cannot be read counts against removal.
 */
export const inspectWorkspace = Effect.fn("taskWorkspaces.inspectWorkspace")(function* (
  root: string,
  /** Commits each repository already held, unreachable from its remotes, right after cloning. */
  clonedCommits: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const problems: Array<string> = [];
  const repositories: Array<string> = [];

  const isLink = (target: string) =>
    fs.readLink(target).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  // Folders still to look in; a list, so a deep tree needs no recursion.
  const pending = [""];
  while (pending.length > 0) {
    const relative = pending.pop()!;
    const directory = path.join(root, relative);
    const names = yield* fs.readDirectory(directory).pipe(
      Effect.orElseSucceed((): Array<string> => {
        problems.push(`${relative || "."} could not be read.`);
        return [];
      }),
    );
    if (names.includes(".git")) repositories.push(relative);
    else if (["HEAD", "objects", "refs"].every((name) => names.includes(name))) {
      problems.push(`${relative || "."} is a bare repository, which cannot be checked.`);
    }
    for (const name of names) {
      if (name === ".git" || name === "node_modules") continue;
      const child = path.join(directory, name);
      if (yield* isLink(child)) continue;
      const info = yield* fs.stat(child).pipe(Effect.orElseSucceed(() => null));
      if (info?.type === "Directory") pending.push(path.join(relative, name));
    }
  }

  const inspect = Effect.fn("taskWorkspaces.inspectCheckout")(function* (relative: string) {
    const cwd = path.join(root, relative);
    const label = relative || ".";
    const run = (args: ReadonlyArray<string>) =>
      git.execute({
        operation: "taskWorkspaces.inspect",
        cwd,
        args,
        maxOutputBytes: 8 * 1024 * 1024,
        appendTruncationMarker: true,
      });
    const lines = (args: ReadonlyArray<string>) =>
      run(args).pipe(
        Effect.map((result) => {
          if (result.stdoutTruncated) problems.push(`${label} holds too much to check.`);
          return result.stdout.split("\n").filter(Boolean);
        }),
      );

    // No optional locks, so looking does not get in the way of an agent's own Git commands.
    const changed = yield* lines([
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
    ]);
    const held = clonedCommits.get(relative);
    const unpushed = (yield* lines(["rev-list", "--all", "--not", "--remotes"])).filter(
      (commit) => !held?.has(commit),
    );
    if ((yield* lines(["stash", "list"])).length > 0)
      problems.push(`${label} has stashed changes.`);
    // `git status` skips files marked assume-unchanged (lower case) or skip-worktree (S).
    if ((yield* lines(["ls-files", "-v"])).some((line) => /^[a-zS] /.test(line))) {
      problems.push(`${label} has files Git is told not to check.`);
    }
    const worktrees = (yield* run(["worktree", "list", "--porcelain"])).stdout
      .split("\n\n")
      .filter((block) => block.startsWith("worktree ") && !/^prunable/m.test(block));
    if (worktrees.length > 1) {
      problems.push(`${label} has worktrees that depend on it. Remove them first.`);
    }
    const ignored = yield* lines([
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]);
    const head = yield* git.execute({
      operation: "taskWorkspaces.branch",
      cwd,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
    });
    return {
      name: relative,
      branch: head.stdout.trim() || null,
      changedFiles: changed.length,
      unpushedCommits: unpushed.length,
      ignored: ignored
        .filter((entry) => !/(^|\/)node_modules\/$/.test(entry))
        .slice(0, IGNORED_LISTED)
        .map((entry) => (relative ? `${relative}/${entry}` : entry)),
    } satisfies CheckoutInspection;
  });

  const checkouts = yield* Effect.forEach(repositories.toSorted(), (relative) =>
    inspect(relative).pipe(
      Effect.orElseSucceed(() => {
        problems.push(`${relative || "."} could not be checked with Git.`);
        return null;
      }),
    ),
  );
  return {
    checkouts: checkouts.filter((checkout) => checkout !== null),
    problems,
  } satisfies WorkspaceInspection;
});
