import type { MemoryLevel } from "@t3tools/contracts/memory";
import * as AgentScope from "@t3tools/shared/AgentScope";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../processRunner.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import type { ProcessRow } from "./rules.ts";
import { SystemProcesses, SystemProcessesError } from "./SystemProcesses.ts";

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** `[[dd-]hh:]mm:ss.cc` */
function cpuSeconds(time: string) {
  const [clock = "", days] = time.split("-").toReversed();
  return (
    clock.split(":").reduce((total, part) => total * 60 + Number(part), 0) +
    Number(days ?? 0) * 86_400
  );
}

// `lstart` in the C locale and UTC: "Thu Dec 31 10:00:00 2026".
const startSeconds = (lstart: string) => Math.floor(Date.parse(`${lstart} GMT`) / 1000);

const COLUMNS =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(\S+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.*)$/;

export function parseProcessList(columns: string, executables: string): ReadonlyArray<ProcessRow> {
  const paths = new Map<number, string>();
  for (const line of executables.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match) paths.set(Number(match[1]), match[2]!.trimEnd());
  }
  return columns.split("\n").flatMap((line) => {
    const match = COLUMNS.exec(line);
    if (!match) return [];
    const [, pid, ppid, uid, rss, time, tty, lstart, command] = match;
    const executable = paths.get(Number(pid));
    // Started between the two listings, or already gone.
    if (executable === undefined) return [];
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid),
        uid: Number(uid),
        bytes: Number(rss) * 1024,
        cpuSeconds: cpuSeconds(time!),
        tty: tty === "??" ? null : tty!,
        startedAt: startSeconds(lstart!),
        executable,
        command: command!,
      },
    ];
  });
}

const levelFromKernel = (value: number): MemoryLevel =>
  value >= 4 ? "critical" : value >= 2 ? "warning" : "normal";

/** The process facts that need only the standard system commands. */
export const makeCommands = Effect.fn("memory.macProcesses.makeCommands")(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const env = { ...(yield* HostProcess.Environment), LC_ALL: "C", TZ: "UTC" };

  const run = (command: string, args: ReadonlyArray<string>, allowedCodes = [0]) =>
    runner
      .run({ command, args, env, timeout: "10 seconds", maxOutputBytes: MAX_OUTPUT_BYTES })
      .pipe(
        Effect.mapError((cause) => new SystemProcessesError({ operation: command, cause })),
        Effect.flatMap((output) =>
          allowedCodes.includes(Number(output.code))
            ? Effect.succeed(output.stdout)
            : Effect.fail(new SystemProcessesError({ operation: command, cause: output.stderr })),
        ),
      );

  return {
    run,
    list: Effect.zipWith(
      run("/bin/ps", ["-axww", "-o", "pid=,ppid=,uid=,rss=,time=,tty=,lstart=,command="]),
      run("/bin/ps", ["-axww", "-o", "pid=,comm="]),
      parseProcessList,
      { concurrent: true },
    ),
    // Exits 1 for a pid no process has.
    startedAt: (pid: number) =>
      run("/bin/ps", ["-o", "lstart=", "-p", String(pid)], [0, 1]).pipe(
        Effect.map((output) => (output.trim() === "" ? null : startSeconds(output.trim()))),
      ),
    signal: (pid: number, signal: "SIGTERM" | "SIGKILL") =>
      Effect.sync(() => {
        try {
          process.kill(pid, signal);
        } catch {
          // Already gone; the caller reads the start time again to know.
        }
      }),
  };
});

export const make = Effect.fn("memory.macProcesses.make")(function* () {
  const { run, list, startedAt, signal } = yield* makeCommands();
  const telemetry = yield* NativeTelemetryClient.NativeTelemetryClient;
  const hostResources = yield* HostResources.HostResources;
  const agentScope = yield* AgentScope.AgentScope;
  const ownUid = process.getuid?.() ?? -1;

  const level = Effect.gen(function* () {
    const reported = yield* telemetry.memoryPressureLevel.pipe(Effect.orElseSucceed(() => null));
    if (reported !== null) return levelFromKernel(reported);
    return yield* run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]).pipe(
      Effect.map((text) => levelFromKernel(Number(text.trim()))),
      Effect.orElseSucceed(() => "normal" as const),
    );
  });

  // The footprint is what Activity Monitor shows; resident size misses compressed memory.
  const footprints = telemetry.processFootprints
    ? telemetry.processFootprints.pipe(Effect.orElseSucceed(() => []))
    : Effect.succeed([]);

  const scan = Effect.gen(function* () {
    const [rows, services, listening, measured] = yield* Effect.all(
      [
        list,
        run("/bin/launchctl", ["list"]),
        // Exits 1 when nothing listens.
        run(
          "/usr/sbin/lsof",
          ["-nP", "-a", "-u", String(ownUid), "-iTCP", "-sTCP:LISTEN", "-Fp"],
          [0, 1],
        ),
        footprints,
      ],
      { concurrency: "unbounded" },
    );
    const footprintOf = new Map(measured.map((row) => [row.pid, row]));
    return {
      rows: rows.map((row) => {
        const found = footprintOf.get(row.pid);
        return found?.footprintBytes !== undefined &&
          Math.floor((found.startTimeMicros ?? 0) / 1_000_000) === row.startedAt
          ? { ...row, bytes: found.footprintBytes }
          : row;
      }),
      ownUid,
      selfPid: process.pid,
      servicePids: new Set(
        services.split("\n").flatMap((line) => {
          const pid = Number(line.split("\t", 1)[0]);
          return pid > 0 ? [pid] : [];
        }),
      ),
      listeningPids: new Set(
        [...listening.matchAll(/^p(\d+)$/gm)].map((match) => Number(match[1])),
      ),
      agentRootPids: new Set(agentScope.processes?.roots.keys()),
    };
  });

  return SystemProcesses.of({
    supported: true,
    level,
    memory: hostResources.read.pipe(
      Effect.map((host) => ({
        totalBytes: host.totalMemoryBytes,
        freeBytes: host.availableMemoryBytes,
      })),
    ),
    scan,
    folders: Effect.fn("SystemProcesses.folders")(function* (pids) {
      const folders = new Map<number, string>();
      if (pids.length === 0) return folders;
      const output = yield* run(
        "/usr/sbin/lsof",
        ["-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"],
        [0, 1],
      ).pipe(Effect.orElseSucceed(() => ""));
      let pid = 0;
      for (const line of output.split("\n")) {
        if (line.startsWith("p")) pid = Number(line.slice(1));
        else if (line.startsWith("n")) folders.set(pid, line.slice(1));
      }
      return folders;
    }),
    startedAt,
    signal,
  });
});
