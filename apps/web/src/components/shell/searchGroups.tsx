import { leadingTask, settledOutcome } from "@t3tools/client-runtime/jobs";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CircleCheckIcon, LayersIcon, MessageCircleIcon } from "lucide-react";

import type { CommandPaletteGroup } from "../CommandPalette.logic";
import { useJobs, useSettledJobs } from "../jobs/useJobs";
import { useTellLead } from "../jobs/useLead";
import { toastManager } from "../ui/toast";

const SEARCHED_SETTLED_JOBS = 100;
const SHOWN_JOBS = 5;

/** The search designs' two extra groups: matching jobs first, "Ask the Chief" last. */
export function useEirSearchGroups(query: string): {
  readonly jobs: ReadonlyArray<CommandPaletteGroup>;
  readonly ask: ReadonlyArray<CommandPaletteGroup>;
} {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const { environmentId, snapshot } = useJobs();
  const settled = useSettledJobs(SEARCHED_SETTLED_JOBS);
  const { tell } = useTellLead(environmentId);
  const text = query.trim();
  if (text.length === 0 || environmentId === null) return { jobs: [], ask: [] };

  const needle = text.toLocaleLowerCase();
  const icon = "size-4 text-muted-foreground";
  const open = [
    ...(snapshot?.jobs ?? []).map((job) => ({
      job,
      path: `/jobs?job=${job.id}`,
      icon: <LayersIcon className={icon} />,
      description:
        leadingTask(snapshot?.tasks.filter((task) => task.jobId === job.id) ?? [])?.title ??
        gt`No tasks yet`,
    })),
    ...(settled?.jobs ?? []).map((job) => {
      const outcome = settledOutcome(settled?.tasks.filter((task) => task.jobId === job.id) ?? []);
      return {
        job,
        path: `/settled?job=${job.id}`,
        icon: <CircleCheckIcon className={icon} />,
        description:
          outcome === "done" ? gt`Settled` : outcome === "failed" ? gt`Failed` : gt`Cancelled`,
      };
    }),
  ]
    .filter(({ job }) => job.title.toLocaleLowerCase().includes(needle))
    .slice(0, SHOWN_JOBS);

  return {
    jobs:
      open.length === 0
        ? []
        : [
            {
              value: "eir-jobs",
              label: gt`Jobs`,
              items: open.map((entry) => ({
                kind: "action",
                value: `eir-job:${entry.job.id}`,
                searchTerms: [entry.job.title],
                title: entry.job.title,
                description: entry.description,
                descriptionBelow: true,
                icon: entry.icon,
                run: async () => router.history.push(entry.path),
              })),
            },
          ],
    ask: [
      {
        value: "eir-ask",
        label: gt`Ask the Chief`,
        items: [
          {
            kind: "action",
            value: "eir-ask-lead",
            searchTerms: [text],
            title: `“${text}”`,
            description: gt`Send this to the Chief as a message`,
            descriptionBelow: true,
            icon: <MessageCircleIcon className={icon} />,
            run: async () => {
              void navigate({ href: "/lead" });
              if (!(await tell(text))) {
                toastManager.add({ type: "error", title: gt`Could not send that to the Chief` });
              }
            },
          },
        ],
      },
    ],
  };
}
