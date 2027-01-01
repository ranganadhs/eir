import { assert, describe, it } from "@effect/vitest";

import {
  classify,
  type ClassifyInput,
  INITIAL_LEVEL,
  nextIdle,
  nextLevel,
  type ProcessRow,
  processKey,
} from "./rules.ts";

const NOW = 1_000_000;
const GiB = 1024 ** 3;

const row = (pid: number, over: Partial<ProcessRow> = {}): ProcessRow => ({
  pid,
  ppid: 1,
  uid: 501,
  startedAt: NOW - 86_400,
  bytes: GiB,
  cpuSeconds: 10,
  tty: null,
  executable: "/opt/homebrew/bin/node",
  command: "node worker.js",
  ...over,
});

const run = (rows: ReadonlyArray<ProcessRow>, over: Partial<ClassifyInput> = {}) =>
  classify({
    rows,
    ownUid: 501,
    selfPid: 900,
    servicePids: new Set(),
    listeningPids: new Set(),
    agentRootPids: new Set(),
    seenUnderEir: new Set(),
    idleSince: new Map(rows.map((entry) => [processKey(entry), NOW - 3_600])),
    now: NOW,
    ...over,
  });

const pids = (processes: ReadonlyArray<{ readonly pid: number }>) =>
  processes.map((entry) => entry.pid);

describe("stale process rules", () => {
  it("lists an old idle process whose parent has ended, with why", () => {
    const [found] = run([row(10)]).stale;
    assert.deepInclude(found, { pid: 10, reason: "parent-ended", idleSeconds: 3_600 });
    const left = row(11);
    assert.strictEqual(
      run([left], { seenUnderEir: new Set([processKey(left)]) }).stale[0]?.reason,
      "left-by-eir",
    );
  });

  it("never lists what must stay", () => {
    const kept: ReadonlyArray<[string, ReadonlyArray<ProcessRow>, Partial<ClassifyInput>?]> = [
      ["another user", [row(10, { uid: 0 })]],
      ["system", [row(10, { executable: "/usr/libexec/thing" })]],
      ["an app", [row(10, { executable: "/Applications/Notes.app/Contents/MacOS/Notes" })]],
      ["in a terminal", [row(10, { tty: "ttys001" })]],
      ["parent of a terminal", [row(10), row(11, { ppid: 10, tty: "ttys001" })]],
      ["live parent", [row(10, { ppid: 500 })]],
      ["a service", [row(10)], { servicePids: new Set([10]) }],
      ["a database", [row(10, { executable: "/opt/homebrew/bin/postgres" })]],
      ["an agent", [row(10, { executable: "/opt/homebrew/bin/codex" })]],
      ["an agent's child", [row(10, { executable: "claude" }), row(11, { ppid: 10 })]],
      ["a tracked agent", [row(10)], { agentRootPids: new Set([10]) }],
      ["Eir itself", [row(900)]],
      ["started by Eir", [row(900), row(10, { ppid: 900 })]],
      ["young", [row(10, { startedAt: NOW - 60 })]],
      ["small", [row(10, { bytes: 1024 })]],
      ["busy lately", [row(10)], { idleSince: new Map() }],
    ];
    for (const [label, rows, over] of kept) {
      assert.deepStrictEqual(pids(run(rows, over).stale), [], label);
    }
  });

  it("marks dev servers and keeps them out of the stale list", () => {
    const named = row(10, { command: "node /x/node_modules/.bin/vite --port 5000" });
    const listening = row(11);
    const found = run([named, listening], { listeningPids: new Set([11]) });
    assert.deepStrictEqual(pids(found.stale), []);
    assert.deepStrictEqual(pids(found.devServers).toSorted(), [10, 11]);
  });

  it("lists a test browser left behind although it is an app", () => {
    const browser = row(10, {
      executable:
        "/Users/x/Library/Caches/ms-playwright/chromium/Chromium.app/Contents/MacOS/Chromium",
      command: "Chromium --headless --remote-debugging-port=0",
    });
    assert.deepStrictEqual(pids(run([browser], { listeningPids: new Set([10]) }).stale), [10]);
  });

  it("counts a process tree as one, and only while the whole tree is idle", () => {
    const rows = [row(10), row(11, { ppid: 10 })];
    assert.strictEqual(run(rows).stale[0]?.bytes, 2 * GiB);
    const key = processKey(rows[0]!);
    let idle = nextIdle(new Map(), new Map([[key, 10]]), 0);
    idle = nextIdle(idle, new Map([[key, 10.5]]), 600);
    assert.strictEqual(idle.get(key)?.idleSince, 0);
    idle = nextIdle(idle, new Map([[key, 70]]), 1_200);
    assert.strictEqual(idle.get(key)?.idleSince, 1_200);
  });
});

describe("memory level", () => {
  it("ignores a short spike and counts one episode until memory stays normal", () => {
    let state = nextLevel(INITIAL_LEVEL, "warning", 0);
    state = nextLevel(state, "normal", 5);
    assert.deepInclude(state, { level: "normal", episode: null });
    state = nextLevel(state, "warning", 10);
    state = nextLevel(state, "warning", 20);
    assert.deepInclude(state, { level: "warning", episode: 20 });
    state = nextLevel(state, "critical", 25);
    state = nextLevel(state, "critical", 35);
    assert.deepInclude(state, { level: "critical", episode: 20 });
    state = nextLevel(state, "normal", 40);
    state = nextLevel(state, "warning", 50);
    state = nextLevel(state, "normal", 60);
    assert.strictEqual(state.episode, 20);
    state = nextLevel(state, "normal", 90);
    assert.deepInclude(state, { level: "normal", episode: null });
  });
});
