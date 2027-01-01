import { tasksNeedingUser } from "@t3tools/client-runtime/jobs";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { MailCard, waitsToSend } from "../messages/MailCard";

import { TaskNeedsCard } from "./jobsUi";
import { PlanCard } from "./PlanCard";
import { useJobs } from "./useJobs";

/** What needs the user's yes or answer, above the Chief's message box. */
export function ChiefCards({ onChange }: { readonly onChange: () => void }) {
  const { environmentId, snapshot } = useJobs();
  const mail = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.messagesLive({ environmentId, input: {} }),
  );
  const drafts = mail.data?.messages.filter(waitsToSend) ?? [];
  if (environmentId === null || snapshot === null) return null;
  const needing = tasksNeedingUser(snapshot.tasks);
  // A suggestion is offered on its own, never folded into a plan.
  const planned = needing.filter(
    (task) => task.state === "waiting_for_approval" && task.suggestion === undefined,
  );
  const cards = needing.filter((task) => !planned.includes(task));
  if (needing.length === 0 && drafts.length === 0) return null;
  return (
    <div data-chief-cards="" className="mb-2 flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
      {snapshot.jobs
        .filter((job) => planned.some((task) => task.jobId === job.id))
        .map((job) => (
          <PlanCard
            key={job.id}
            environmentId={environmentId}
            job={job}
            tasks={snapshot.tasks.filter((task) => task.suggestion === undefined)}
            onChange={onChange}
          />
        ))}
      {cards.map((task) => (
        <TaskNeedsCard
          key={task.id}
          environmentId={environmentId}
          job={snapshot.jobs.find(({ id }) => id === task.jobId)}
          task={task}
        />
      ))}
      {drafts.map((draft) => (
        <MailCard key={draft.id} environmentId={environmentId} mail={draft} />
      ))}
    </div>
  );
}
