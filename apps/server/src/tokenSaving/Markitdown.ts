// oxlint-disable effecttsgo/node-builtin-import -- uv and Python are external processes with output caps.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import locked from "./markitdownRequirements.json" with { type: "json" };

const PYPI = "https://pypi.org/simple";
const SETUP_TIMEOUT_MS = 10 * 60_000;
const CONVERT_TIMEOUT_MS = 15_000;
const KEEP_CONVERTED_MS = 14 * 24 * 60 * 60_000;
const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_MEMORY_BYTES = 1024 * 1024 * 1024;

/**
 * Converts one local file and nothing else: plugins stay off, no model or cloud option is given,
 * and every network call fails, so a document cannot make it fetch an address.
 */
const RUNNER = `
import os, socket, sys, threading, time

def refuse(*args, **kwargs):
    raise OSError("network access is off")

socket.socket.connect = refuse
socket.socket.connect_ex = refuse
socket.create_connection = refuse
socket.getaddrinfo = refuse

try:
    import resource
except ImportError:
    resource = None

def watch_memory():
    unit = 1 if sys.platform == "darwin" else 1024
    while True:
        if resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit > ${MAX_MEMORY_BYTES}:
            os._exit(3)
        time.sleep(0.1)

if resource is not None:
    threading.Thread(target=watch_memory, daemon=True).start()

from markitdown import MarkItDown, StreamInfo

with open(sys.argv[1], "rb") as file:
    result = MarkItDown(enable_plugins=False).convert_stream(
        file, stream_info=StreamInfo(extension=sys.argv[2])
    )
text = result.markdown.encode("utf-8", "replace")
if len(text) > ${MAX_OUTPUT_BYTES}:
    text = text[:${MAX_OUTPUT_BYTES}].decode("utf-8", "ignore").encode("utf-8")
    text += b"\\n\\n[Extracted text truncated.]"
sys.stdout.buffer.write(text)
`;

class MarkitdownError extends Schema.TaggedError<MarkitdownError>()("MarkitdownError", {
  step: Schema.Literals(["setup", "convert"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return this.step === "setup"
      ? "Couldn't set up markitdown. Documents are read as before; the next start tries again."
      : "markitdown couldn't convert a document.";
  }
}

export class Markitdown extends Context.Service<
  Markitdown,
  {
    /** The file as Markdown, or undefined to read it as if markitdown did not exist. */
    readonly convert: (path: string) => Effect.Effect<string | undefined>;
    /** Installs markitdown into Eir's own data folder unless it is there. Never fails. */
    readonly setUp: Effect.Effect<void>;
  }
>()("t3/tokenSaving/Markitdown") {}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const environment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";

  const sha256 = (bytes: Uint8Array) => digest.digestHex(Digest.sha256, bytes);
  const requirements = `${locked.requirements.join("\n")}\n`;
  const version = (yield* sha256(
    new TextEncoder().encode(`${locked.python}\n${requirements}`),
  )).slice(0, 16);
  const root = path.join(stateDir, "markitdown");
  // Another lock file gets another folder, so an update never changes one that is in use.
  const install = path.join(root, version);
  const python = windows
    ? path.join(install, "venv", "Scripts", "python.exe")
    : path.join(install, "venv", "bin", "python");
  const finished = path.join(install, "finished");
  const cache = path.join(root, "converted", version);
  // Several callers ask for the same file, and each failure can take the whole time limit.
  const failed = new Set<string>();
  const ready = yield* Ref.make(yield* fs.exists(finished).pipe(Effect.orElseSucceed(() => false)));

  const run = (
    step: MarkitdownError["step"],
    command: string,
    args: ReadonlyArray<string>,
    options: { readonly env: NodeJS.ProcessEnv; readonly timeout: number; readonly cwd: string },
  ) =>
    Effect.tryPromise({
      try: (signal) =>
        new Promise<string>((resolve, reject) => {
          NodeChildProcess.execFile(
            command,
            [...args],
            {
              ...options,
              signal,
              encoding: "utf8",
              killSignal: "SIGKILL",
              maxBuffer: MAX_OUTPUT_BYTES + 1024,
              windowsHide: true,
            },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
          );
        }),
      catch: (cause) => new MarkitdownError({ step, cause }),
    });

  /** Apps opened from the desktop often lack the folders uv's installers use. */
  const findUv = Effect.fn("Markitdown.findUv")(function* () {
    const name = windows ? "uv.exe" : "uv";
    const onPath = (environment.PATH ?? environment.Path ?? "").split(windows ? ";" : ":");
    const usual = [
      path.join(homeDirectory, ".local", "bin"),
      path.join(homeDirectory, ".cargo", "bin"),
      ...(windows ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ];
    for (const folder of [...onPath, ...usual]) {
      if (!path.isAbsolute(folder)) continue;
      const file = path.join(folder, name);
      if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) return file;
    }
    return undefined;
  });

  const installLocked = Effect.fn("Markitdown.install")(function* (uv: string) {
    yield* fs.remove(install, { recursive: true, force: true });
    yield* fs.makeDirectory(install, { recursive: true });
    const lockFile = path.join(install, "requirements.txt");
    yield* fs.writeFileString(lockFile, requirements);
    const options = {
      cwd: install,
      timeout: SETUP_TIMEOUT_MS,
      env: {
        ...environment,
        UV_NO_CONFIG: "1",
        // Eir's own Python, so nothing touches or depends on the user's.
        UV_PYTHON_INSTALL_DIR: path.join(root, "python"),
        UV_PYTHON_INSTALL_BIN: "0",
        VIRTUAL_ENV: undefined,
      },
    };
    const venv = path.join(install, "venv");
    yield* run(
      "setup",
      uv,
      ["venv", "--managed-python", "--python", locked.python, "--no-project", "--no-cache", venv],
      options,
    );
    yield* run(
      "setup",
      uv,
      [
        "pip",
        "install",
        "--python",
        python,
        "--require-hashes",
        "--only-binary",
        ":all:",
        "--default-index",
        PYPI,
        "--no-cache",
        "-r",
        lockFile,
      ],
      options,
    );
    yield* fs.writeFileString(finished, "");
  });

  /** Attachments keep their own text; this only spares converting the same file again. */
  const removeOldConversions = Effect.gen(function* () {
    if (!(yield* fs.exists(cache))) return;
    const oldest = (yield* Clock.currentTimeMillis) - KEEP_CONVERTED_MS;
    for (const name of yield* fs.readDirectory(cache)) {
      const { mtime } = yield* fs.stat(path.join(cache, name));
      if (Option.isSome(mtime) && mtime.value.getTime() < oldest)
        yield* fs.remove(path.join(cache, name), { force: true });
    }
  });

  const setUp = Effect.gen(function* () {
    yield* removeOldConversions;
    if (yield* Ref.get(ready)) return;
    const uv = yield* findUv();
    if (uv === undefined) {
      yield* Effect.logInfo("markitdown is not set up, because uv is not installed.");
      return;
    }
    yield* installLocked(uv);
    yield* Ref.set(ready, true);
    // Installs and conversions of earlier versions.
    for (const folder of [root, path.dirname(cache)])
      for (const name of yield* fs
        .readDirectory(folder)
        .pipe(Effect.orElseSucceed((): Array<string> => [])))
        if (/^[0-9a-f]{16}$/.test(name) && name !== version)
          yield* fs.remove(path.join(folder, name), { recursive: true, force: true });
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Couldn't set up markitdown.", { cause })),
    Effect.withSpan("Markitdown.setUp"),
  );

  const convertFile = Effect.fn("Markitdown.convertFile")(function* (file: string) {
    if (Number((yield* fs.stat(file)).size) > MAX_INPUT_BYTES) return undefined;
    const bytes = yield* fs.readFile(file);
    const extension = path.extname(file).toLowerCase();
    const converted = path.join(cache, `${yield* sha256(bytes)}${extension}.md`);
    if (yield* fs.exists(converted)) return yield* fs.readFileString(converted);
    if (failed.has(converted)) return undefined;
    // It sees one copy in an empty folder, never the folder the document came from.
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "eir-document-" });
    const copy = path.join(folder, `document${extension}`);
    yield* fs.writeFile(copy, bytes);
    const args = ["-I", "-X", "utf8", "-c", RUNNER, copy, extension];
    const markdown = yield* run("convert", python, args, {
      cwd: folder,
      timeout: CONVERT_TIMEOUT_MS,
      // No keys, tokens or proxies of the user.
      env: {
        PATH: environment.PATH,
        HOME: folder,
        TMPDIR: folder,
        TEMP: folder,
        TMP: folder,
        SystemRoot: environment.SystemRoot,
      },
    }).pipe(Effect.tapError(() => Effect.sync(() => failed.add(converted))));
    // A scan has no text; the agent then opens the file itself.
    if (markdown.trim() === "") {
      failed.add(converted);
      return undefined;
    }
    yield* fs.makeDirectory(cache, { recursive: true });
    const pending = `${converted}.${path.basename(folder)}`;
    yield* fs
      .writeFileString(pending, markdown, { mode: 0o600 })
      .pipe(Effect.andThen(fs.rename(pending, converted)));
    return markdown;
  }, Effect.scoped);

  const convert = Effect.fn("Markitdown.convert")(
    function* (file: string) {
      return (yield* Ref.get(ready)) ? yield* convertFile(file) : undefined;
    },
    Effect.catch((cause) =>
      Effect.logInfo("A document is read without markitdown.", { cause }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

  return Markitdown.of({ setUp, convert });
});

/** Starts the setup beside the server's start, which never waits for it. */
export const layer = Layer.effect(
  Markitdown,
  Effect.tap(make, ({ setUp }) => Effect.forkScoped(setUp)),
);
