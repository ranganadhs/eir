import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { JobTask } from "@t3tools/contracts/jobs";
import type { MeetingTask } from "@t3tools/contracts/meetings";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** The queue's side of the development list. */
export function useMeetingJobs(environmentId: EnvironmentId) {
  const { data } = useEnvironmentQuery(serverEnvironment.jobsLive({ environmentId, input: {} }));
  const add = useAtomCommand(serverEnvironment.addJobTasks);
  const control = useAtomCommand(serverEnvironment.controlJobTasks);
  const of = (task: MeetingTask): JobTask | undefined =>
    data?.tasks.findLast(
      (job) =>
        job.state !== "cancelled" &&
        job.source.type === "meeting" &&
        job.source.meetingTaskId === task.id,
    );
  return {
    of,
    queue: async (
      tasks: ReadonlyArray<MeetingTask>,
      details: (task: MeetingTask) => string,
    ): Promise<void> => {
      const fresh = tasks.filter((task) => of(task) === undefined);
      for (const task of fresh) {
        await add({
          environmentId,
          input: {
            tasks: [
              {
                title: task.title,
                details: details(task),
                source: { type: "meeting", meetingTaskId: task.id },
                ...(task.projectId === null ? {} : { projectId: task.projectId }),
              },
            ],
          },
        });
      }
    },
    cancel: async (task: MeetingTask): Promise<void> => {
      const job = of(task);
      if (job === undefined || job.state === "done") return;
      await control({ environmentId, input: { taskIds: [job.id], action: "cancel" } });
    },
  };
}
