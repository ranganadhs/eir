import { newProjectFolderName } from "@t3tools/shared/path";

const MAX_SLUG = 40;

/** A short folder name from a task's title, safe on every system. */
export function workspaceSlug(title: string): string {
  const slug = newProjectFolderName(title);
  if (slug === "project") return "task";
  if (slug.length <= MAX_SLUG) return slug;
  const cut = slug.slice(0, MAX_SLUG + 1);
  const atWord = cut.slice(0, cut.lastIndexOf("-"));
  return newProjectFolderName(atWord.length >= 12 ? atWord : slug.slice(0, MAX_SLUG));
}

/** The folder a repository is cloned into, from the last part of its address. */
export function repositoryFolderName(source: string): string {
  const last =
    source
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  const name = last
    .replace(/\.git$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64);
  return name === "" || /^(con|prn|aux|nul|com\d|lpt\d|node_modules)$/i.test(name)
    ? "repository"
    : name;
}
