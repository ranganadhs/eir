import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { Job, JobTask } from "@t3tools/contracts/jobs";
import { useGT } from "gt-react";

import { Button } from "../ui/button";
import { formatGigabytes, useControlTasks } from "./jobsUi";

/** A job whose tasks wait for the user's yes, shown as the plan to approve. */
export function PlanCard(props: {
  readonly environmentId: EnvironmentId;
  readonly job: Job;
  readonly tasks: ReadonlyArray<JobTask>;
  readonly onChange?: () => void;
}) {
  const gt = useGT();
  const control = useControlTasks(props.environmentId);
  const tasks = props.tasks.filter(
    (task) => task.jobId === props.job.id && task.state !== "cancelled",
  );
  return (
    <section className="rounded-xl border border-warning bg-card p-4">
      <h3 className="text-sm font-semibold">{props.job.title}</h3>
      {props.job.summary ? (
        <p className="mt-1 text-xs text-muted-foreground">{props.job.summary}</p>
      ) : null}
      <ol className="mt-3 divide-y border-y">
        {tasks.map((task, index) => (
          <li key={task.id} className="flex items-center gap-3 py-2.5 text-sm">
            <span className="text-muted-foreground">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate">{task.title}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatGigabytes(task.weightBytes)}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="warning" onClick={() => void control(tasks, "approve")}>
          {gt`Start`}
        </Button>
        {props.onChange ? (
          <Button size="sm" variant="secondary" onClick={props.onChange}>
            {gt`Change the plan`}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onClick={() => void control(tasks, "cancel")}>
          {gt`Not now`}
        </Button>
      </div>
    </section>
  );
}
