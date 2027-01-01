import { jobColumn } from "@t3tools/client-runtime/jobs";
import type { JobsSnapshot } from "@t3tools/contracts/jobs";
import { useGT } from "gt-react";
import { PanelRightIcon } from "lucide-react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useQuietThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import { formatClock } from "./jobsUi";
import { TASK_ASIDE_WIDE, useTaskAsideStore } from "./taskAsideStore";
import { useJobs } from "./useJobs";
import { useSendToThread } from "./useSendToThread";

/** What runs and what waits, and when the next round is. */
function useChiefStatus(snapshot: JobsSnapshot | null) {
  const gt = useGT();
  const rounds = usePrimarySettings((settings) => settings.leadRounds);
  if (snapshot === null) return "";
  if (snapshot.held) return gt`Everything is stopped`;
  const running = snapshot.tasks.filter((task) => jobColumn(task) === "running").length;
  const waiting = snapshot.tasks.filter((task) => jobColumn(task) === "waiting").length;
  const tasks =
    running === 0 && waiting === 0
      ? gt`Nothing is running`
      : gt`Tasks running: ${{ running }}. In line: ${{ waiting }}.`;
  return rounds && snapshot.nextRoundAt
    ? `${gt`Round at ${{ time: formatClock(snapshot.nextRoundAt) }}`} · ${tasks}`
    : tasks;
}

/** The line above the Chief's conversation. */
export function ChiefBar() {
  const gt = useGT();
  const { snapshot } = useJobs();
  const status = useChiefStatus(snapshot);
  const wide = useMediaQuery(TASK_ASIDE_WIDE);
  const shells = useQuietThreadShells();
  const send = useSendToThread();
  const leads = (snapshot?.tasks ?? [])
    .filter((task) => task.state === "running" || task.state === "waiting_for_user")
    .flatMap((task) => shells.find(({ id }) => id === task.threadId) ?? []);
  return (
    <div data-task-bar="" className="flex shrink-0 items-center gap-2 border-b px-4 py-2">
      <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{status}</p>
      <Button
        size="xs"
        variant="secondary"
        disabled={leads.length === 0}
        onClick={() => {
          const text = gt`Where does this stand? Say what is done, what is running and what you need from me.`;
          for (const lead of leads) void send(lead, text);
        }}
      >
        {gt`Nudge everyone`}
      </Button>
      {wide ? null : (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Task leads`}
          onClick={() => useTaskAsideStore.setState({ sheetOpen: true })}
        >
          <PanelRightIcon />
        </Button>
      )}
    </div>
  );
}
