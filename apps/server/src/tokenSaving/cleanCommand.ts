// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- runs once per agent command, before the Effect graph loads.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeStreamConsumers from "node:stream/consumers";

import { cleanOutput, MAX_CLEANED_LENGTH } from "./cleanOutput.ts";
import {
  cleanForAgent,
  mayClean,
  newOriginalPath,
  recordSaving,
  SHARED_THREAD,
  TOOL_OUTPUT_DIR_ENV,
  withNotice,
} from "./outputStore.ts";

const USAGE = `Usage: eir clean [--fields a,b] -- <command>

Runs the command and prints a shorter version of a long output for an agent.
The exit code stays the same and errors are never removed.
`;
/** A caller may stop a slow command; by then it must know where the output so far is. */
const SLOW_COMMAND_MS = 10_000;
/** A background process the command left behind can hold its output open for ever. */
const LEFT_OPEN_MS = 2_000;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const write = (stream: NodeJS.WriteStream, chunk: string | Buffer) =>
  new Promise<void>((resolve) => {
    stream.write(chunk, () => resolve());
  });

function parse(args: ReadonlyArray<string>) {
  const separator = args.indexOf("--");
  if (separator === -1 || separator === args.length - 1) return null;
  const flags = args.slice(0, separator);
  const command = args.slice(separator + 1);
  if (flags.length === 0) return { command, fields: undefined };
  const value =
    flags.length === 2 && flags[0] === "--fields"
      ? flags[1]
      : flags.length === 1
        ? /^--fields=(.+)$/.exec(flags[0]!)?.[1]
        : undefined;
  return value === undefined ? null : { command, fields: value.split(",") };
}

/** People's terminals, files and /dev/null get the output untouched. */
const goesToAgent = () =>
  [1, 2].every((descriptor) => {
    const info = NodeFS.fstatSync(descriptor);
    return info.isFIFO() || info.isSocket();
  });

export async function runCleanCommand(args: ReadonlyArray<string>): Promise<void> {
  const parsed = parse(args);
  if (parsed === null) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const { command, fields } = parsed;
  const root = process.env[TOOL_OUTPUT_DIR_ENV];
  const threadId = process.env.T3CODE_THREAD_ID || SHARED_THREAD;
  const path =
    root && goesToAgent() && (await mayClean(root, threadId).catch(() => false))
      ? await newOriginalPath(root, threadId).catch(() => undefined)
      : undefined;

  const env = { ...process.env };
  // The shim that started this needs it; Electron apps the command opens would break on it.
  delete env.ELECTRON_RUN_AS_NODE;
  const options: NodeChildProcess.SpawnOptions = {
    env,
    stdio: path === undefined ? "inherit" : ["inherit", "pipe", "pipe"],
  };
  // Windows runs npm and most other tools as .cmd files, which only a shell starts.
  const child =
    // oxlint-disable-next-line t3code/no-global-process-runtime -- this loads without Effect.
    command.length === 1 || NodeOS.platform() === "win32"
      ? NodeChildProcess.spawn(
          command.length === 1
            ? command[0]!
            : command.map((part) => (/^[\w./:=@\\-]+$/.test(part) ? part : `"${part}"`)).join(" "),
          { ...options, shell: true },
        )
      : NodeChildProcess.spawn(command[0]!, command.slice(1), options);
  const forward = (signal: NodeJS.Signals) => void child.kill(signal);
  for (const signal of SIGNALS) process.on(signal, forward);

  const chunks: Array<{ readonly stream: NodeJS.WriteStream; readonly data: Buffer }> = [];
  let bytes = 0;
  let file: number | undefined;
  /** Set once the output is passed on as it comes, because it is too large or cannot be saved. */
  let passing = false;
  const passOn = () => {
    passing = true;
    for (const { stream, data } of chunks.splice(0)) stream.write(data);
  };
  const collect = (source: NodeJS.ReadableStream | null, stream: NodeJS.WriteStream) =>
    source?.on("data", (data: Buffer) => {
      if (passing) {
        // Reading waits for a slow reader, as it would without this wrapper.
        if (!stream.write(data)) {
          source.pause();
          stream.once("drain", () => source.resume());
        }
        return;
      }
      chunks.push({ stream, data });
      bytes += data.length;
      try {
        file ??= NodeFS.openSync(path!, "wx", 0o600);
        NodeFS.writeSync(file, data);
      } catch {
        passOn();
      }
      if (bytes > MAX_CLEANED_LENGTH) passOn();
    });
  collect(child.stdout, process.stdout);
  collect(child.stderr, process.stderr);
  const slow =
    path === undefined
      ? undefined
      : setTimeout(() => {
          if (!passing) process.stderr.write(`[Still running. Full output so far: ${path}]\n`);
        }, SLOW_COMMAND_MS);

  const { code, signal } = await new Promise<{
    readonly code: number;
    readonly signal: NodeJS.Signals | null;
  }>((resolve) => {
    let failed = false;
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (failed || child.pid !== undefined) return;
      failed = true;
      process.stderr.write(`eir clean: ${command[0]}: ${error.message}\n`);
      resolve({ code: error.code === "ENOENT" ? 127 : 126, signal: null });
    });
    child.on("exit", (exitCode, exitSignal) => {
      const done = () => resolve({ code: exitCode ?? 1, signal: exitSignal });
      child.on("close", done);
      setTimeout(done, LEFT_OPEN_MS).unref();
    });
  });
  clearTimeout(slow);
  child.stdout?.destroy();
  child.stderr?.destroy();
  if (file !== undefined) NodeFS.closeSync(file);

  let kept = false;
  if (path !== undefined && !passing) {
    const original = Buffer.concat(chunks.map(({ data }) => data)).toString("utf8");
    const cleaned = cleanOutput(original, { command: command.join(" "), fields });
    const shortened = cleaned === null ? null : withNotice(original, cleaned, path);
    if (shortened === null) {
      for (const { stream, data } of chunks) await write(stream, data);
    } else {
      kept = true;
      await write(process.stdout, `${shortened}\n`);
      await recordSaving(root!, {
        at: Date.now(),
        threadId,
        source: "eir clean",
        before: original.length,
        after: shortened.length,
      }).catch(() => undefined);
    }
  }
  if (path !== undefined && !kept) NodeFS.rmSync(path, { force: true });
  await Promise.all([write(process.stdout, ""), write(process.stderr, "")]);
  for (const name of SIGNALS) process.off(name, forward);
  if (signal !== null) {
    process.kill(process.pid, signal);
    // Reached only when the signal does not end this process.
    process.exitCode = 128 + (NodeOS.constants.signals[signal] ?? 0);
    return;
  }
  // A process left in the background would otherwise keep this one alive.
  process.exit(code);
}

/** Pi's extension runs in Pi's own process: it sends an output here and gets the shorter one back. */
export async function runCleanOutputWorker(): Promise<void> {
  const root = process.env[TOOL_OUTPUT_DIR_ENV];
  const threadId = process.env.T3CODE_THREAD_ID;
  const input = JSON.parse(await NodeStreamConsumers.text(process.stdin)) as {
    readonly text: string;
    readonly command?: string;
  };
  if (!root || !threadId) return;
  const shortened = await cleanForAgent({
    root,
    threadId,
    source: "pi",
    text: input.text,
    command: input.command,
    now: Date.now(),
  });
  if (shortened !== null) await write(process.stdout, shortened);
}
