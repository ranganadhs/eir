// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- `eir clean` runs per command, so this must load without Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { cleanOutput, type CleanedOutput } from "./cleanOutput.ts";

/** Tells an agent's shell where full outputs go. Threads come from T3CODE_THREAD_ID. */
export const TOOL_OUTPUT_DIR_ENV = "T3CODE_TOOL_OUTPUT_DIR";
/** The script agents run as `eir`. Pi's extension calls it by this path. */
export const AGENT_COMMAND_ENV = "T3CODE_AGENT_COMMAND";
/** For agents whose one process serves many threads, so their shells cannot name theirs. */
export const SHARED_THREAD = "shared";
const SHARED_KEPT_MS = 14 * 24 * 60 * 60 * 1000;
/** Past this a thread's output is no longer shortened, so nothing is ever deleted under an agent. */
const MAX_THREAD_BYTES = 200 * 1024 * 1024;

const ENABLED_FILE = "enabled";
const FULL_FILE = "full";
const FILE_NAME = /^[0-9a-f]{16}\.txt$/;

export interface Saving {
  readonly at: number;
  readonly threadId: string;
  readonly source: string;
  /** Characters, from which readers estimate tokens. */
  readonly before: number;
  readonly after: number;
}

/** Inside the attachments folder, which every agent may already read without asking. */
export const toolOutputRoot = (attachmentsDir: string) =>
  NodePath.join(attachmentsDir, "tool-output");

export const threadFolder = (root: string, threadId: string) =>
  NodePath.join(root, "threads", threadId.replace(/[^\w-]/g, "_"));

const exists = (path: string) =>
  NodeFSP.access(path).then(
    () => true,
    () => false,
  );

const setFlag = async (path: string, on: boolean) => {
  if (!on) return NodeFSP.rm(path, { force: true });
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(path, "", { mode: 0o600 });
};
/** Files, because `eir clean` and Pi's extension run in other processes and must see a change at once. */
export const setCleaningEnabled = (root: string, on: boolean) =>
  setFlag(NodePath.join(root, ENABLED_FILE), on);
export const setFullOutputWanted = (root: string, threadId: string, on: boolean) =>
  setFlag(NodePath.join(threadFolder(root, threadId), FULL_FILE), on);

async function folderBytes(folder: string): Promise<number> {
  const names = await NodeFSP.readdir(folder).catch(() => []);
  const sizes = await Promise.all(
    names.map((name) =>
      NodeFSP.stat(NodePath.join(folder, name)).then(
        (info) => info.size,
        () => 0,
      ),
    ),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function mayClean(root: string, threadId: string): Promise<boolean> {
  const folder = threadFolder(root, threadId);
  return (
    (await exists(NodePath.join(root, ENABLED_FILE))) &&
    !(await exists(NodePath.join(folder, FULL_FILE))) &&
    (await folderBytes(folder)) < MAX_THREAD_BYTES
  );
}

export async function newOriginalPath(root: string, threadId: string): Promise<string> {
  const folder = threadFolder(root, threadId);
  await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  return NodePath.join(folder, `${NodeCrypto.randomBytes(8).toString("hex")}.txt`);
}

const NOTICE =
  /^\[Eir shortened this output from \d+ to (\d+) characters\. Removed: .*\. Full output: (.+)\]$/m;

/** The cleaned text with its notice, or null when the notice eats up the saving. */
export function withNotice(original: string, cleaned: CleanedOutput, path: string): string | null {
  const notice = `[Eir shortened this output from ${original.length} to ${cleaned.text.length} characters. Removed: ${cleaned.removed.join(", ")}. Full output: ${path}]`;
  const text = `${cleaned.text}\n${notice}`;
  return text.length > original.length * 0.8 ? null : text;
}

export async function recordSaving(root: string, saving: Saving): Promise<void> {
  const folder = NodePath.join(root, "saved");
  await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  const day = new Date(saving.at).toISOString().slice(0, 10);
  await NodeFSP.appendFile(NodePath.join(folder, `${day}.ndjson`), `${JSON.stringify(saving)}\n`, {
    mode: 0o600,
  });
}

export async function readSavings(root: string, days: ReadonlyArray<string>): Promise<Saving[]> {
  const files = await Promise.all(
    days.map((day) =>
      NodeFSP.readFile(NodePath.join(root, "saved", `${day}.ndjson`), "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      ),
    ),
  );
  return files
    .join("")
    .split("\n")
    .flatMap((line) => {
      try {
        const saving = JSON.parse(line) as Partial<Saving>;
        return typeof saving.threadId === "string" &&
          Number.isSafeInteger(saving.at) &&
          Number.isSafeInteger(saving.before) &&
          Number.isSafeInteger(saving.after)
          ? [saving as Saving]
          : [];
      } catch {
        return [];
      }
    });
}

export interface CleanForAgentInput {
  readonly root: string;
  readonly threadId: string;
  /** Which path shortened it, such as "claude" or "ci_logs". */
  readonly source: string;
  readonly text: string;
  readonly now: number;
  readonly command?: string | undefined;
  readonly fields?: ReadonlyArray<string> | undefined;
}

/** What the agent gets instead of `text`, or null to give it `text`. */
export async function cleanForAgent(input: CleanForAgentInput): Promise<string | null> {
  const { root, threadId, text } = input;
  // Shortened already, by `eir clean`.
  if (NOTICE.test(text)) return null;
  const cleaned = cleanOutput(text, input);
  if (cleaned === null || !(await mayClean(root, threadId))) return null;
  const path = await newOriginalPath(root, threadId);
  const shortened = withNotice(text, cleaned, path);
  if (shortened === null) return null;
  await NodeFSP.writeFile(path, text, { mode: 0o600 });
  await recordSaving(root, {
    at: input.now,
    threadId,
    source: input.source,
    before: text.length,
    after: shortened.length,
  }).catch(() => undefined);
  return shortened;
}

/** Puts the full output back for people. Null when nothing in `text` was shortened by Eir. */
export async function restoreOutput(root: string, text: string): Promise<string | null> {
  const found = NOTICE.exec(text);
  if (found === null) return null;
  const path = found[2]!;
  const threads = NodePath.join(root, "threads");
  // Any process can print such a notice, so only files this store wrote are read.
  if (
    !FILE_NAME.test(NodePath.basename(path)) ||
    NodePath.dirname(NodePath.dirname(path)) !== threads ||
    NodePath.normalize(path) !== path
  )
    return null;
  const original = await NodeFSP.readFile(path, "utf8").catch(() => null);
  if (original === null) return null;
  const start = Math.max(0, found.index - 1 - Number(found[1]));
  return text.slice(0, start) + original + text.slice(found.index + found[0].length);
}

/** No thread's deletion removes these, so they go by age. */
export async function removeOldSharedOutputs(root: string, now: number): Promise<void> {
  const folder = threadFolder(root, SHARED_THREAD);
  for (const name of await NodeFSP.readdir(folder).catch(() => [])) {
    const path = NodePath.join(folder, name);
    const { mtimeMs } = await NodeFSP.stat(path);
    if (now - mtimeMs > SHARED_KEPT_MS) await NodeFSP.rm(path, { force: true });
  }
}

export const removeThreadOutputs = (root: string, threadId: string) =>
  NodeFSP.rm(threadFolder(root, threadId), { recursive: true, force: true });
