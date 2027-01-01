import { assert, describe, it } from "@effect/vitest";

import { LEARNED_TEXT_MAX_CHARS, learnedText } from "./learnedFiles.ts";

describe("learnedText", () => {
  it("stays under the limit and is empty when nothing applies", () => {
    const item = (id: string) => ({
      id,
      kind: "behaviour" as const,
      title: id,
      body: "word ".repeat(200),
      project: null,
      enabled: true,
    });
    const many = Array.from({ length: 20 }, (_, index) => item(`item-${index}`));
    const { text, ids } = learnedText(many, []);
    assert.isAtMost(text.length, LEARNED_TEXT_MAX_CHARS);
    assert.isAbove(ids.length, 0);
    assert.equal(learnedText([{ ...item("off"), enabled: false }], []).text, "");
  });
});
