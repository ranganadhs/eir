import { describe, expect, it } from "vite-plus/test";

import { cleanOutput, htmlToText, readsExactText } from "./cleanOutput.ts";

const lines = <A>(count: number, make: (index: number) => A) =>
  Array.from({ length: count }, (_, index) => make(index));

const cleaned = (text: string, command?: string) => {
  const result = cleanOutput(text, { command });
  expect(result).not.toBeNull();
  return result!;
};

describe("cleanOutput", () => {
  it("reduces a test run to its failures and summary", () => {
    const failure = [
      " ✗ adds a loaf to the basket",
      "   AssertionError: expected 2 to be 3",
      "     at basket (/bakery/src/basket.test.ts:14:9)",
      "     details: { loaves: 2 }",
    ];
    const text = [
      "RUN bakery",
      ...lines(90, (index) => ` ✓ bakes loaf number ${index} (3 ms)`),
      ...failure,
      ...lines(90, (index) => ` ✓ sells loaf number ${index} (2 ms)`),
      "Tests  1 failed | 180 passed",
      "Duration 1.2s",
    ].join("\n");
    const result = cleaned(text);
    for (const line of [...failure, "RUN bakery", "Tests  1 failed | 180 passed", "Duration 1.2s"])
      expect(result.text.split("\n")).toContain(line);
    expect(result.text.length).toBeLessThan(text.length / 3);
    expect(result.removed.join()).toMatch(/passing test lines/);
  });

  it("keeps every error, warning and stack line wherever it stands", () => {
    const important = [
      "npm WARN old-package@1.0.0 is deprecated",
      "\u001B[31mERROR\u001B[0m could not write bun.txt",
      "Traceback (most recent call last):",
      '  File "oven.py", line 3, in heat',
      "OvenError: too hot",
      "permission denied: flour",
      "fatal: no such recipe",
      "process exited with code 137",
    ];
    const text = important
      .flatMap((line) => [...lines(40, (index) => `npm http fetch GET 200 /p${index}`), line])
      .concat(lines(40, (index) => `npm http fetch GET 200 /q${index}`))
      .join("\n");
    const result = cleaned(text);
    for (const line of important)
      expect(result.text).toContain(line.replaceAll("\u001B[31m", "").replaceAll("\u001B[0m", ""));
  });

  it("keeps an error that a progress bar overwrote", () => {
    const bar = lines(200, (index) => `[=====>     ] ${index % 100}%`);
    bar.splice(120, 0, "warning: slow mirror");
    const result = cleaned(`start\n${bar.join("\r")}\ndone`);
    expect(result.text.split("\n")).toEqual(["start", "warning: slow mirror", bar.at(-1), "done"]);
  });

  it("folds repeats and lines that differ only in their time, with a count", () => {
    const text = [
      ...lines(6, (index) => `boot ${index}`),
      ...lines(80, () => "waiting for the oven to heat up"),
      ...lines(80, (index) => `2031-01-02T03:04:${String(index % 60).padStart(2, "0")}Z heartbeat`),
      ...lines(16, (index) => `end ${index}`),
    ].join("\n");
    const result = cleaned(text).text;
    expect(result).toContain("[the line above came 79 more times]");
    expect(result).toContain("[78 lines like the one above, only the time differs]");
    expect(result).toContain("boot 0");
    expect(result).toContain("end 15");
  });

  it("cuts a table to its header, a sample and a count, but keeps its failed rows", () => {
    const rows = lines(300, (index) => ` ${index} | loaf ${index} | baked`);
    rows[150] = " 150 | loaf 150 | failed";
    const result = cleaned([" id | name | state", "----+------+------", ...rows].join("\n")).text;
    expect(result).toContain(" id | name | state");
    expect(result).toContain(rows[150]);
    expect(result).toMatch(/rows removed, 302 lines in this table/);
  });

  it("samples long JSON lists, keeps errors in them and cuts to the asked fields", () => {
    const items = lines(200, (index) => ({ id: index, name: `loaf ${index}`, crust: "thick" }));
    const withError = items.map((item, index) =>
      index === 90 ? { ...item, error: "burnt" } : item,
    );
    const text = JSON.stringify({ items: withError });
    expect(cleaned(text).text).toContain("burnt");
    expect(cleaned(text).text).toContain("200 in this list");
    const picked = cleanOutput(text, { fields: ["name"] })!;
    expect(picked.text).toContain("loaf 0");
    expect(picked.text).toContain("burnt");
    expect(picked.text).not.toContain("crust");
  });

  it("leaves JSON alone when parsing would change a long id", () => {
    const text = JSON.stringify(lines(200, (index) => ({ index }))).replace(
      "0",
      "12345678901234567890",
    );
    expect(cleanOutput(text)).toBeNull();
  });

  it("turns a page into readable text and refuses one with an unclosed script", () => {
    expect(
      htmlToText('<html><style>p{}</style><h2>Menu</h2><p>Rye &amp; <a href="/oat">oat</a></p>'),
    ).toBe("## Menu\n\nRye & [oat](/oat)");
    expect(htmlToText("<html><script>let a = 1; <p>Bread</p>")).toBeNull();
  });

  it("keeps the original for short, exact or barely shortened output", () => {
    expect(cleanOutput("short")).toBeNull();
    const prose = lines(200, (index) => `line ${index} says something of its own`).join("\n");
    expect(cleanOutput(prose)).toBeNull();
    const repeated = "same\n".repeat(2_000);
    expect(cleanOutput(repeated)).not.toBeNull();
    expect(cleanOutput(repeated, { command: "cat notes.txt" })).toBeNull();
  });

  it("knows which commands print exact text", () => {
    for (const command of ["cd a && cat b", "git diff HEAD", "git -C x show abc", "rg foo | head"])
      expect(readsExactText(command)).toBe(true);
    for (const command of ["pnpm test", "git status", "make category", "npm install"])
      expect(readsExactText(command)).toBe(false);
  });
});
