import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import type {
  RepositoryCandidate,
  TaskWorkspace,
  TaskWorkspaceCheckout,
} from "@t3tools/contracts/taskWorkspaces";

export { suggestRepositories } from "@t3tools/contracts/taskWorkspaces";

/** The repositories the known projects were cloned from, each once. */
export function knownRepositories(
  projects: ReadonlyArray<{ readonly repositoryIdentity?: RepositoryIdentity | null | undefined }>,
): ReadonlyArray<RepositoryCandidate> {
  const byKey = new Map<string, RepositoryCandidate>();
  for (const { repositoryIdentity: identity } of projects) {
    if (!identity || byKey.has(identity.canonicalKey)) continue;
    const source = identity.locator.remoteUrl;
    const name = identity.name ?? identity.canonicalKey.split("/").at(-1) ?? source;
    byKey.set(identity.canonicalKey, { source, name });
  }
  return Array.from(byKey.values()).sort((left, right) => left.name.localeCompare(right.name));
}

export type UnsavedWork =
  | { readonly kind: "unknown" | "none" }
  | { readonly kind: "files" | "commits"; readonly count: number };

const total = (
  checkouts: ReadonlyArray<TaskWorkspaceCheckout>,
  key: "changedFiles" | "unpushedCommits",
) => checkouts.reduce((sum, checkout) => sum + checkout[key], 0);

export function unsavedWork(workspace: TaskWorkspace): UnsavedWork {
  const { measurement } = workspace;
  if (measurement === null) return { kind: "unknown" };
  const files = total(measurement.checkouts, "changedFiles");
  if (files > 0) return { kind: "files", count: files };
  const commits = total(measurement.checkouts, "unpushedCommits");
  if (commits > 0) return { kind: "commits", count: commits };
  return { kind: measurement.problems.length > 0 ? "unknown" : "none" };
}

const DAY_MS = 86_400_000;

/**
 * Workspaces worth offering to remove: nothing unsaved, nothing running, and either every
 * thread settled or unused for `unusedDays` (0 never counts by age).
 */
export function removableWorkspaces(
  workspaces: ReadonlyArray<TaskWorkspace>,
  unusedDays: number,
  now: number,
): ReadonlyArray<TaskWorkspace> {
  return workspaces.filter(
    (workspace) =>
      workspace.status === "ready" &&
      !workspace.busy &&
      unsavedWork(workspace).kind === "none" &&
      (workspace.settled ||
        (unusedDays > 0 && now - Date.parse(workspace.lastUsedAt) >= unusedDays * DAY_MS)),
  );
}
