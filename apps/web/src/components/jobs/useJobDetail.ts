import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobDetail, JobId } from "@t3tools/contracts/jobs";
import { useEffect, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** One job's details and history, read again when `version` changes. */
export function useJobDetail(
  environmentId: EnvironmentId | null,
  jobId: JobId | null,
  version: string,
): JobDetail | null {
  const read = useAtomCommand(serverEnvironment.readJob, { reportFailure: false });
  const [detail, setDetail] = useState<{ version: string; value: JobDetail } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server has no job detail stream
  useEffect(() => {
    if (environmentId === null || jobId === null) return;
    let current = true;
    void read({ environmentId, input: { jobId } }).then((result) => {
      if (current && result._tag === "Success") setDetail({ version, value: result.value });
    });
    return () => {
      current = false;
    };
  }, [environmentId, jobId, version, read]);
  // The last answer stays up while a newer one is read.
  return detail?.value.job.id === jobId ? detail.value : null;
}
