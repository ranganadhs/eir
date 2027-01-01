import type { LearnedItem, LearningKind, LearningSnapshot } from "@t3tools/contracts/learning";

export const itemsOfKind = (
  snapshot: Pick<LearningSnapshot, "items">,
  kind: LearningKind,
): ReadonlyArray<LearnedItem> => snapshot.items.filter((item) => item.kind === kind);

/** Numbered or bulleted lines in a skill. */
export const stepCount = (body: string) =>
  body.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s/.test(line)).length;

export const unusedItems = (
  snapshot: Pick<LearningSnapshot, "items" | "unused">,
): ReadonlyArray<LearnedItem> => snapshot.items.filter(({ id }) => snapshot.unused.includes(id));

/** The hours offered for the daily check, keeping a hand-set time choosable. */
export function reviewTimeChoices(current: string): ReadonlyArray<string> {
  const hours = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);
  return hours.includes(current) ? hours : [...hours, current].sort();
}
