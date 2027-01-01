import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobsSettled, JobsSnapshot } from "@t3tools/contracts/jobs";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** The primary environment's open jobs, live. */
export function useJobs(): {
  readonly environmentId: EnvironmentId | null;
  readonly snapshot: JobsSnapshot | null;
  readonly error: string | null;
} {
  const environmentId = usePrimaryEnvironmentId();
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.jobsLive({ environmentId, input: {} }),
  );
  return { environmentId, snapshot: query.data, error: query.error };
}

/** Finished jobs, read again whenever their count changes. */
export function useSettledJobs(limit: number): JobsSettled | null {
  const { environmentId, snapshot } = useJobs();
  const count = snapshot?.settledCount;
  const list = useAtomCommand(serverEnvironment.listSettledJobs, { reportFailure: false });
  const [settled, setSettled] = useState<JobsSettled | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server has no settled stream
  useEffect(() => {
    if (environmentId === null || count === undefined) return;
    let current = true;
    void list({ environmentId, input: { limit } }).then((result) => {
      if (current && result._tag === "Success") setSettled(result.value);
    });
    return () => {
      current = false;
    };
  }, [environmentId, count, limit, list]);
  return settled;
}
