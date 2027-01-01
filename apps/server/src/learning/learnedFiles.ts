import type { LearnedItem } from "@t3tools/contracts/learning";

/** About 1,000 tokens: what every agent session carries at most. */
export const LEARNED_TEXT_MAX_CHARS = 4_000;

type FileFields = Pick<LearnedItem, "title" | "body" | "project" | "enabled" | "learnedAt">;

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Forgiving, because people edit these by hand: a file with no header is all body. */
export function parseLearnedFile(text: string, fileName: string): FileFields {
  const header = FRONT_MATTER.exec(text);
  const fields = new Map(
    (header?.[1] ?? "").split("\n").flatMap((line) => {
      const colon = line.indexOf(":");
      return colon < 1
        ? []
        : [[line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()] as const];
    }),
  );
  return {
    title: fields.get("title") || fileName.replace(/\.md$/, "").replaceAll("-", " "),
    body: text.slice(header?.[0].length ?? 0).trim(),
    project: fields.get("project") || null,
    enabled: fields.get("enabled") !== "false",
    learnedAt: fields.get("learned") || null,
  };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function renderLearnedFile(file: FileFields): string {
  return [
    "---",
    `title: ${oneLine(file.title)}`,
    ...(file.project === null ? [] : [`project: ${oneLine(file.project)}`]),
    `enabled: ${file.enabled}`,
    ...(file.learnedAt === null ? [] : [`learned: ${file.learnedAt}`]),
    "---",
    "",
    file.body.trim(),
    "",
  ].join("\n");
}

/**
 * What an agent is told. A project rule goes only where `projectNames` (the thread's project folder
 * and title) names its project. Items are taken whole, most specific first, until the limit.
 */
export function learnedText(
  items: ReadonlyArray<Pick<LearnedItem, "id" | "kind" | "title" | "body" | "project" | "enabled">>,
  projectNames: ReadonlyArray<string>,
): { readonly text: string; readonly ids: ReadonlyArray<string> } {
  const names = new Set(projectNames);
  const sections = [
    { heading: "In this project:", kind: "rule" },
    { heading: "Always:", kind: "behaviour" },
    { heading: "Skills, for when a task matches one:", kind: "skill" },
  ] as const;
  const open =
    "<learned_preferences>\nThe user approved these earlier. Follow them; what the user says now wins.";
  const close = "</learned_preferences>";
  let room = LEARNED_TEXT_MAX_CHARS - open.length - close.length - 2;
  const ids: Array<string> = [];
  const blocks = sections.flatMap(({ heading, kind }) => {
    const entries: Array<string> = [];
    for (const item of items) {
      if (item.kind !== kind || !item.enabled) continue;
      if (kind === "rule" && (item.project === null || !names.has(item.project))) continue;
      const body = kind === "skill" ? item.body.trim() : oneLine(item.body);
      const entry =
        kind === "skill"
          ? `## ${oneLine(item.title)}\n${body}`
          : `- ${oneLine(item.title)}${body === "" ? "" : `: ${body}`}`;
      const cost = entry.length + 1 + (entries.length === 0 ? heading.length + 1 : 0);
      if (cost > room) continue;
      room -= cost;
      entries.push(entry);
      ids.push(item.id);
    }
    return entries.length === 0 ? [] : [[heading, ...entries].join("\n")];
  });
  return { text: ids.length === 0 ? "" : [open, ...blocks, close].join("\n"), ids };
}
