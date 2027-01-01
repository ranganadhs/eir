import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const TaskWorkspaceId = TrimmedNonEmptyString.pipe(Schema.brand("TaskWorkspaceId"));
export type TaskWorkspaceId = typeof TaskWorkspaceId.Type;

export const TaskRepositoryInput = Schema.Struct({
  /** A clone address, or the full path of a repository on the same machine. */
  source: TrimmedNonEmptyString,
  /** The folder it is cloned into. Taken from the address when left out. */
  name: Schema.optionalKey(TrimmedNonEmptyString),
});
export type TaskRepositoryInput = typeof TaskRepositoryInput.Type;

export const TaskRepository = Schema.Struct({
  name: TrimmedNonEmptyString,
  source: TrimmedNonEmptyString,
  status: Schema.Literals(["waiting", "cloning", "ready", "failed"]),
  error: Schema.NullOr(Schema.String),
});
export type TaskRepository = typeof TaskRepository.Type;

/** What one repository inside a workspace holds, as last looked at. */
export const TaskWorkspaceCheckout = Schema.Struct({
  /** Path inside the workspace. */
  name: Schema.String,
  branch: Schema.NullOr(Schema.String),
  changedFiles: Schema.Number,
  unpushedCommits: Schema.Number,
});
export type TaskWorkspaceCheckout = typeof TaskWorkspaceCheckout.Type;

export const TaskWorkspaceMeasurement = Schema.Struct({
  /** Null where the size cannot be read. */
  bytes: Schema.NullOr(Schema.Number),
  checkouts: Schema.Array(TaskWorkspaceCheckout),
  /** Reasons, besides changes and commits, why it cannot be removed. */
  problems: Schema.Array(Schema.String),
});
export type TaskWorkspaceMeasurement = typeof TaskWorkspaceMeasurement.Type;

export const TaskWorkspace = Schema.Struct({
  id: TaskWorkspaceId,
  /** The folder's name. */
  slug: TrimmedNonEmptyString,
  title: Schema.String,
  path: TrimmedNonEmptyString,
  /** Set once every repository is cloned and the folder is a project. */
  projectId: Schema.NullOr(ProjectId),
  status: Schema.Literals(["cloning", "ready", "failed", "missing"]),
  error: Schema.NullOr(Schema.String),
  repositories: Schema.Array(TaskRepository),
  createdAt: IsoDateTime,
  lastUsedAt: IsoDateTime,
  /** It has threads and every one of them is settled. */
  settled: Schema.Boolean,
  /** An agent is working in it now. */
  busy: Schema.Boolean,
  measurement: Schema.NullOr(TaskWorkspaceMeasurement),
});
export type TaskWorkspace = typeof TaskWorkspace.Type;

export const TaskWorkspacesSnapshot = Schema.Struct({
  /** The folder new workspaces are made in, in full. */
  baseDirectory: Schema.String,
  workspaces: Schema.Array(TaskWorkspace),
});
export type TaskWorkspacesSnapshot = typeof TaskWorkspacesSnapshot.Type;

export const TaskWorkspaceCreateInput = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  repositories: Schema.Array(TaskRepositoryInput).check(Schema.isMaxLength(12)),
});
export type TaskWorkspaceCreateInput = typeof TaskWorkspaceCreateInput.Type;

export const TaskWorkspaceIdInput = Schema.Struct({ workspaceId: TaskWorkspaceId });
export type TaskWorkspaceIdInput = typeof TaskWorkspaceIdInput.Type;

/** Everything removing a workspace would delete, and why it may not. */
export const TaskWorkspaceCleanupPlan = Schema.Struct({
  workspaceId: TaskWorkspaceId,
  path: Schema.String,
  /** Every file and folder directly inside it. */
  entries: Schema.Array(Schema.String),
  /** Files Git ignores, which exist nowhere else. */
  ignored: Schema.Array(Schema.String),
  bytes: Schema.NullOr(Schema.Number),
  blockers: Schema.Array(Schema.String),
});
export type TaskWorkspaceCleanupPlan = typeof TaskWorkspaceCleanupPlan.Type;

export const TaskWorkspaceCleanupInput = Schema.Struct({
  workspaceId: TaskWorkspaceId,
  /** The entries the user was shown. A folder that changed since is not removed. */
  entries: Schema.Array(Schema.String),
});
export type TaskWorkspaceCleanupInput = typeof TaskWorkspaceCleanupInput.Type;

export class TaskWorkspacesError extends Schema.TaggedError<TaskWorkspacesError>()(
  "TaskWorkspacesError",
  { message: Schema.String },
) {}

/** A release of the app this one came from. Every text in it was written by someone else. */
export const UpstreamRelease = Schema.Struct({
  tag: Schema.String,
  name: Schema.String,
  notes: Schema.String,
  url: Schema.String,
  publishedAt: Schema.NullOr(Schema.String),
});
export type UpstreamRelease = typeof UpstreamRelease.Type;

export const UpstreamReleaseSnapshot = Schema.Struct({
  /** A release not yet seen, or null. */
  release: Schema.NullOr(UpstreamRelease),
});
export type UpstreamReleaseSnapshot = typeof UpstreamReleaseSnapshot.Type;

export const UpstreamReleaseDismissInput = Schema.Struct({ tag: TrimmedNonEmptyString });
export type UpstreamReleaseDismissInput = typeof UpstreamReleaseDismissInput.Type;

export interface RepositoryCandidate {
  readonly source: string;
  readonly name: string;
}

const GENERIC_WORDS = new Set(
  "about after also application backend bugs build change client code common core create data docs error feature fixes from frontend into make module page project repo server service shared should test tests that this tool tools update when with work".split(
    " ",
  ),
);

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const telling = (text: string) =>
  new Set(words(text).filter((word) => word.length >= 4 && !GENERIC_WORDS.has(word)));

/**
 * Which of the known repositories a task needs, best first. A repository named in full wins;
 * otherwise a telling part of its name, or what similar earlier tasks used, can suggest it.
 */
export function suggestRepositories(input: {
  readonly text: string;
  readonly known: ReadonlyArray<RepositoryCandidate>;
  readonly earlier: ReadonlyArray<{
    readonly title: string;
    readonly sources: ReadonlyArray<string>;
  }>;
}): ReadonlyArray<RepositoryCandidate> {
  const spaced = ` ${words(input.text).join(" ")} `;
  const mentioned = telling(input.text);
  const similar = input.earlier.filter(
    (task) => [...telling(task.title)].filter((word) => mentioned.has(word)).length >= 2,
  );
  const scored = input.known.map((candidate) => {
    const name = words(candidate.name).join(" ");
    const named = name !== "" && spaced.includes(` ${name} `);
    const part = [...telling(candidate.name)].some((word) => mentioned.has(word));
    const used = similar.filter((task) => task.sources.includes(candidate.source)).length;
    return { candidate, named, score: (named ? 10 : part ? 2 : 0) + Math.min(used, 3) * 2 };
  });
  const anyNamed = scored.some(({ named }) => named);
  const chosen = scored.filter(({ named, score }) => (anyNamed ? named || score >= 4 : score > 0));
  // Sorting the copy `filter` made; Hermes has no `toSorted`.
  chosen.sort((left, right) => right.score - left.score);
  return chosen.map(({ candidate }) => candidate);
}
