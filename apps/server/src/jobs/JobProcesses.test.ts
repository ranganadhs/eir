import { assert, it } from "@effect/vitest";

import { commandProcesses } from "./JobProcesses.ts";

const row = (pid: number, ppid: number, startTimeMs: number) => ({
  identity: { pid, startTimeMs },
  ppid,
  residentBytes: 0,
  cpuTimeMs: 0,
});
const rows = [
  row(10, 1, 0),
  // A tool server, there since the agent began.
  row(11, 10, 50),
  row(20, 10, 100_000),
  row(21, 20, 100_100),
  // Began long after its command did, and ends with it.
  row(22, 21, 300_000),
  // Someone else's.
  row(30, 1, 100_000),
];
const pids = (startedAt: number, list = rows) =>
  commandProcesses(list, { agentPid: 10, startedAt }).map(({ identity }) => identity.pid);

it("finds only the hung command's own processes, or none when it is not certain", () => {
  assert.deepStrictEqual(pids(100_000), [22, 21, 20]);
  assert.deepStrictEqual(pids(200_000), []);
  // Two commands began together.
  assert.deepStrictEqual(pids(100_000, [...rows, row(40, 10, 100_050)]), []);
});
