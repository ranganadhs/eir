/** Shortens tool output with fixed rules. Whenever a rule is unsure, the caller keeps the original. */
export interface CleanedOutput {
  readonly text: string;
  /** What is no longer there, such as "24 passing test lines". */
  readonly removed: ReadonlyArray<string>;
}

export interface CleanOptions {
  /** The command that printed it. Output of commands that read files or diffs is never cleaned. */
  readonly command?: string | undefined;
  /** JSON fields the caller asked for; the others are dropped. */
  readonly fields?: ReadonlyArray<string> | undefined;
}

export const MIN_CLEANED_LENGTH = 2_000;
export const MAX_CLEANED_LENGTH = 4 * 1024 * 1024;
const MIN_SAVED_SHARE = 0.2;
const FIRST_LINES_KEPT = 5;
const LAST_LINES_KEPT = 15;
const CONTEXT_BEFORE = 3;
const CONTEXT_AFTER = 12;
const MAX_LINE = 2_000;
const MIN_TABLE_ROWS = 60;
const MAX_ARRAY = 20;
const MAX_JSON_DEPTH = 64;

const IMPORTANT =
  /error|err!|\berr\b|warn|fail|fatal|panic|exception|traceback|critical|severe|denied|refus|forbidden|unauthori[sz]ed|cannot|can't|could ?n[o']t|unable|undefined|not found|not ok|no such|missing|abort|killed|crash|segfault|segmentation|core dumped|time[d]?[ -]?out|conflict|deprecat|vulnerab|invalid|illegal|unexpected|unresolved|unknown|unsupported|mismatch|assert|expected|received|actual:|caused by|exit(ed)?( with)?( code| status)|out of memory|\boom\b|skipped|[✗✘✖×❌⚠⨯●]/i;
const STACK = /^\s*(?:at\s+\S|File ".*", line \d|[\^~]+\s*$|-->|>\s*\d+\s*\||E\s{2,})/;

export const isImportantLine = (line: string) => IMPORTANT.test(line);

const ESCAPES = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export const stripEscapes = (text: string) =>
  text.includes("\u001B") ? text.replace(ESCAPES, "") : text;

const EXACT_READERS =
  /(?:^|[;&|(\n`]|\$\()\s*(?:sudo\s+|command\s+|time\s+|env\s+)*(?:[\w./-]*\/)?(?:cat|bat|batcat|head|tail|less|more|sed|awk|gawk|nl|cut|grep|egrep|fgrep|rg|ag|ack|diff|jq|yq|xxd|od|hexdump|base64|strings|patch)\b/;
const EXACT_GIT =
  /\bgit\b[^;&|\n]*\s(?:diff|show|blame|grep|cat-file|format-patch|log\s[^;&|\n]*(?:-p|--patch))\b/;
const EXACT_GH = /\bgh\b[^;&|\n]*\s(?:diff|--jq|-q|--template|-t)\b/;

/** File contents, diffs and searches: the agent works on the exact text. */
export const readsExactText = (command: string) =>
  EXACT_READERS.test(command) || EXACT_GIT.test(command) || EXACT_GH.test(command);

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

class Removed {
  readonly #counts = new Map<string, number>();
  add(what: string, count: number) {
    if (count > 0) this.#counts.set(what, (this.#counts.get(what) ?? 0) + count);
  }
  list(): ReadonlyArray<string> {
    return [...this.#counts].map(([what, count]) =>
      what.endsWith("*") ? what.slice(0, -1) : plural(count, what),
    );
  }
}

interface Line {
  readonly text: string;
  readonly keep: boolean;
}

/** A terminal shows only what followed the last carriage return. */
function settleCarriageReturns(line: string, removed: Removed): ReadonlyArray<string> {
  if (!line.includes("\r")) return [line];
  const parts = line.split("\r").filter((part) => part.trim() !== "");
  const last = parts.pop() ?? "";
  const important = [...new Set(parts.filter(isImportantLine))];
  removed.add("overwritten progress update", parts.length - important.length);
  return [...important, last];
}

const PASSED_TEST =
  /^\s*(?:[✓✔√]\s|ok \d+\b|PASS\s|--- PASS:|test .+ \.\.\. ok\s*$)|\sPASSED(?:\s+\[\s*\d+%\])?\s*$/;

/** Marks lines no rule may drop: both ends, errors, and what stands around an error. */
function protect(lines: ReadonlyArray<string>): Array<Line> {
  const keep = new Uint8Array(lines.length);
  keep.fill(1, 0, FIRST_LINES_KEPT);
  keep.fill(1, Math.max(0, lines.length - LAST_LINES_KEPT));
  let after = 0;
  lines.forEach((line, index) => {
    if (isImportantLine(line) || STACK.test(line)) {
      keep.fill(1, Math.max(0, index - CONTEXT_BEFORE), index + 1);
      // A passing test may be named after an error; its neighbours are no detail of a failure.
      if (!PASSED_TEST.test(line)) after = CONTEXT_AFTER;
      return;
    }
    if (after > 0 && !PASSED_TEST.test(line)) {
      keep[index] = 1;
      // An error's indented details run on past the usual context.
      if (!/^\s+\S/.test(line)) after -= 1;
    } else after = 0;
  });
  return lines.map((text, index) => ({ text, keep: keep[index] === 1 }));
}

const PROGRESS =
  /^\s*(?:[⠀-⣿|/\\-]\s*$|[⠀-⣿]\s|(?:[\w./:@-]+\s+){0,4}\[?[=#>.\-█▓▒░━╸ ]{6,}\]?\s*\d{1,3}(?:\.\d+)?\s*%|\d{1,3}(?:\.\d+)?\s*%(?:\s|$)|Progress:)/;
const INSTALL =
  /^\s*(?:npm (?:http|timing|sill|verb)\b|Downloading\b|Downloaded\b|Fetching\b|Fetched\b|Collecting\b|Using cached\b|Requirement already satisfied\b|Unpacking\b|Selecting previously\b|Preparing to unpack\b|Setting up\b|Get:\d+ |Hit:\d+ |Compiling \S+ v\d|Checking \S+ v\d|Installing \S+ \(|- Installing \S+|Pouring \S+|[0-9a-f]{12}: (?:Pulling fs layer|Waiting|Verifying Checksum|Download complete|Downloading|Extracting|Pull complete|Already exists))/;

function dropRuns(
  lines: ReadonlyArray<Line>,
  pattern: RegExp,
  what: string,
  removed: Removed,
): Array<Line> {
  const out: Array<Line> = [];
  for (let index = 0; index < lines.length;) {
    let end = index;
    while (end < lines.length && !lines[end]!.keep && pattern.test(lines[end]!.text)) end += 1;
    if (end - index >= 3) {
      removed.add(what, end - index);
      out.push({ text: `[${plural(end - index, what)} removed]`, keep: true });
      index = end;
    } else {
      out.push(...lines.slice(index, Math.max(end, index + 1)));
      index = Math.max(end, index + 1);
    }
  }
  return out;
}

const TIMES =
  /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:[.,]\d+)?(?:Z|\s?[+-]\d\d:?\d\d)?|\b\d\d:\d\d:\d\d(?:[.,]\d+)?/g;

function foldRepeats(lines: ReadonlyArray<Line>, removed: Removed): Array<Line> {
  const out: Array<Line> = [];
  for (let index = 0; index < lines.length;) {
    const first = lines[index]!;
    let same = index + 1;
    while (same < lines.length && lines[same]!.text === first.text) same += 1;
    if (same - index >= 3) {
      const count = same - index - 1;
      if (first.text.trim() === "") {
        removed.add("empty line", count);
        out.push(first);
      } else {
        removed.add("repeated line", count);
        out.push(first, { text: `[the line above came ${count} more times]`, keep: true });
      }
      index = same;
      continue;
    }
    const timeless = first.text.replace(TIMES, "");
    if (!first.keep && timeless !== first.text) {
      let end = index + 1;
      while (
        end < lines.length &&
        !lines[end]!.keep &&
        lines[end]!.text.replace(TIMES, "") === timeless
      )
        end += 1;
      if (end - index >= 4) {
        const count = end - index - 2;
        removed.add("line that differed only in its time*", count);
        out.push(
          first,
          { text: `[${count} lines like the one above, only the time differs]`, keep: true },
          lines[end - 1]!,
        );
        index = end;
        continue;
      }
    }
    out.push(first);
    index += 1;
  }
  return out;
}

const columnsOf = (line: string): string | null => {
  for (const separator of ["|", "\t", ","]) {
    const count = line.split(separator).length - 1;
    if (count >= (separator === "," ? 2 : 1)) return `${separator}${count}`;
  }
  return null;
};
const isRule = (line: string) => /^[\s|+:=-]+$/.test(line) && line.includes("-");

function sampleTables(lines: ReadonlyArray<Line>, removed: Removed): Array<Line> {
  const out: Array<Line> = [];
  for (let index = 0; index < lines.length;) {
    const columns = columnsOf(lines[index]!.text);
    let end = index;
    while (
      columns !== null &&
      end < lines.length &&
      (columnsOf(lines[end]!.text) === columns || isRule(lines[end]!.text))
    )
      end += 1;
    if (end - index < MIN_TABLE_ROWS) {
      out.push(...lines.slice(index, Math.max(end, index + 1)));
      index = Math.max(end, index + 1);
      continue;
    }
    const table = lines.slice(index, end);
    let gap = 0;
    const close = () => {
      if (gap === 0) return;
      removed.add("table row", gap);
      out.push({
        text: `[${plural(gap, "row")} removed, ${table.length} lines in this table]`,
        keep: true,
      });
      gap = 0;
    };
    table.forEach((line, row) => {
      if (line.keep || row < 8 || row >= table.length - 2) {
        close();
        out.push(line);
      } else gap += 1;
    });
    close();
    index = end;
  }
  return out;
}

function cutLongLines(lines: ReadonlyArray<Line>, removed: Removed): Array<Line> {
  return lines.map((line) => {
    if (line.text.length <= MAX_LINE || isImportantLine(line.text)) return line;
    const cut = line.text.length - 600;
    removed.add("middle of very long lines*", 1);
    return {
      ...line,
      text: `${line.text.slice(0, 400)} [${cut} characters removed] ${line.text.slice(-200)}`,
    };
  });
}

function cleanLines(text: string, removed: Removed): string | null {
  const raw = text.replaceAll("\r\n", "\n").split("\n");
  const settled = raw.flatMap((line) => settleCarriageReturns(line, removed));
  let lines = protect(settled);
  lines = dropRuns(lines, PASSED_TEST, "passing test line", removed);
  lines = dropRuns(lines, INSTALL, "package install line", removed);
  lines = dropRuns(lines, PROGRESS, "progress line", removed);
  lines = foldRepeats(lines, removed);
  lines = sampleTables(lines, removed);
  lines = cutLongLines(lines, removed);
  const cleaned = lines.map((line) => line.text);
  const present = new Set(cleaned);
  // The rules above never drop such a line. If one ever does, the original is used.
  const lost = raw.some(
    (line) =>
      !present.has(line) &&
      line.split("\r").some((part) => isImportantLine(part) && !present.has(part)),
  );
  return lost ? null : cleaned.join("\n");
}

const ERROR_KEY = /error|warn|fail|exception|stack|reason|detail/i;
const hasContent = (value: unknown) =>
  value !== null && value !== undefined && value !== false && value !== "" && value !== 0;

function pickFields(value: unknown, fields: ReadonlySet<string>, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return value;
  if (Array.isArray(value)) {
    const items = value.map((item) => pickFields(item, fields, depth + 1));
    return items.some((item) => item !== undefined) ? items.map((item) => item ?? {}) : undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const picked = Object.entries(value).flatMap(([key, entry]) => {
    if (fields.has(key) || (ERROR_KEY.test(key) && hasContent(entry))) return [[key, entry]];
    const inner = pickFields(entry, fields, depth + 1);
    return inner === undefined ? [] : [[key, inner]];
  });
  return picked.length === 0 ? undefined : Object.fromEntries(picked);
}

function sampleJson(value: unknown, removed: Removed, depth = 0): unknown {
  if (depth > MAX_JSON_DEPTH) return value;
  if (typeof value === "string") {
    if (value.length <= MAX_LINE || isImportantLine(value)) return value;
    removed.add("middle of long texts*", 1);
    return `${value.slice(0, 400)} [${value.length - 600} characters removed] ${value.slice(-200)}`;
  }
  if (Array.isArray(value)) {
    if (value.length <= MAX_ARRAY) return value.map((item) => sampleJson(item, removed, depth + 1));
    const out: Array<unknown> = [];
    let gap = 0;
    const close = () => {
      if (gap === 0) return;
      removed.add("list item", gap);
      out.push(`[${plural(gap, "item")} removed, ${value.length} in this list]`);
      gap = 0;
    };
    value.forEach((item, index) => {
      const kept =
        index < 3 || index === value.length - 1 || isImportantLine(JSON.stringify(item) ?? "");
      if (!kept) {
        gap += 1;
        return;
      }
      close();
      out.push(sampleJson(item, removed, depth + 1));
    });
    close();
    return out;
  }
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, sampleJson(entry, removed, depth + 1)]),
  );
}

function parseJson(text: string): { readonly value: unknown } | null {
  if (!/^\s*[[{]/.test(text)) return null;
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

function cleanJson(
  text: string,
  value: unknown,
  fields: ReadonlyArray<string> | undefined,
  removed: Removed,
): string | null {
  // Parsing would round these numbers, and they are usually ids.
  if (/(?:^|[\s:,[])-?\d[\d.]{15,}(?=[\s,\]}]|$)/.test(text)) return null;
  const picked = fields?.length ? pickFields(value, new Set(fields)) : undefined;
  if (picked !== undefined) removed.add("fields nobody asked for*", 1);
  return JSON.stringify(sampleJson(picked ?? value, removed), null, 1);
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const decodeEntities = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
    if (name !== undefined) return ENTITIES[String(name).toLowerCase()] ?? whole;
    const code = decimal === undefined ? Number.parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** Null when a block never closes, which would hide the rest of the page. */
function dropBlocks(html: string, open: string, close: string): string | null {
  const lower = html.toLowerCase();
  let out = "";
  let from = 0;
  for (;;) {
    const start = lower.indexOf(open, from);
    if (start === -1) return out + html.slice(from);
    const end = lower.indexOf(close, start + open.length);
    if (end === -1) return null;
    out += html.slice(from, start);
    from = end + close.length;
  }
}

export function htmlToText(html: string): string | null {
  let text: string | null = html;
  for (const [open, close] of [
    ["<!--", "-->"],
    ["<script", "</script>"],
    ["<style", "</style>"],
    ["<svg", "</svg>"],
    ["<template", "</template>"],
  ] as const) {
    if (text !== null) text = dropBlocks(text, open, close);
  }
  if (text === null) return null;
  const links: Array<string> = [];
  const plain = text
    .replace(/<a\s[^<>]*?href\s*=\s*["']([^"'<>]*)["'][^<>]*>/gi, (_tag, href: string) => {
      links.push(href);
      return "[";
    })
    .replace(/<\/a\s*>/gi, () => {
      const href = links.pop();
      return href === undefined ? "" : `](${href})`;
    })
    .replace(/<h([1-6])[^<>]*>/gi, (_tag, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<li[^<>]*>/gi, "\n- ")
    .replace(/<\/t[dh]\s*>/gi, " | ")
    .replace(
      /<(?:br|\/?(?:p|div|tr|table|ul|ol|pre|section|article|header|footer|main|nav|h[1-6]|title|form|option|blockquote|dt|dd))\b[^<>]*>/gi,
      "\n",
    )
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/<!doctype[^<>]*>/gi, "");
  return decodeEntities(plain)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const isHtml = (text: string) => /^\s*(?:<!doctype html|<html[\s>])/i.test(text);

/** Null means "use the original": too little saved, exact text wanted, or not sure. */
export function cleanOutput(text: string, options: CleanOptions = {}): CleanedOutput | null {
  if (text.length < MIN_CLEANED_LENGTH || text.length > MAX_CLEANED_LENGTH) return null;
  if (text.includes("\0")) return null;
  if (options.command !== undefined && readsExactText(options.command)) return null;
  const removed = new Removed();
  const uncoloured = stripEscapes(text);
  if (uncoloured !== text) removed.add("colour codes*", 1);
  const json = parseJson(uncoloured);
  let cleaned: string | null;
  if (json !== null) cleaned = cleanJson(uncoloured, json.value, options.fields, removed);
  else if (isHtml(uncoloured)) {
    const page = htmlToText(uncoloured);
    if (page === null || page.length < 200) return null;
    removed.add("HTML tags, scripts and styles*", 1);
    cleaned = cleanLines(page, removed);
  } else cleaned = cleanLines(uncoloured, removed);
  if (cleaned === null || cleaned.length > text.length * (1 - MIN_SAVED_SHARE)) return null;
  return { text: cleaned, removed: removed.list() };
}

/** About four characters a token in English text and code. An estimate, and shown as one. */
export const estimateTokens = (characters: number) => Math.ceil(characters / 4);
