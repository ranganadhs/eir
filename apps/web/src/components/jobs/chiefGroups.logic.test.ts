import type { Job, JobTask } from "@t3tools/contracts/jobs";
import { describe, expect, it } from "vite-plus/test";

import { groupTaskLeads } from "./chiefGroups.logic";

const NOW = "2027-01-01T12:00:00.000Z";
const job = (id: string) => ({ id, title: id }) as unknown as Job;
const task = (jobId: string, state: JobTask["state"], finishedAt: string | null = null) =>
  ({ id: jobId, jobId, state, needs: null, finishedAt }) as unknown as JobTask;

describe("groupTaskLeads", () => {
  it("lists each open job once, under what it needs", () => {
    const groups = groupTaskLeads(
      {
        jobs: ["ask", "run", "today", "old", "dropped"].map(job),
        tasks: [
          task("ask", "waiting_for_user"),
          task("run", "running"),
          task("today", "done", NOW),
          task("old", "done", "2020-01-01T00:00:00.000Z"),
          task("dropped", "cancelled"),
        ],
      },
      null,
      new Date(NOW).toDateString(),
    );
    const ids = (rows: ReadonlyArray<{ job: Job }>) => rows.map((row) => row.job.id);
    expect([ids(groups.needsYou), ids(groups.working), ids(groups.doneToday)]).toEqual([
      ["ask"],
      ["run"],
      ["today"],
    ]);
  });
});
