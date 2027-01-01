import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { JobsSnapshot } from "@t3tools/contracts/jobs";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { useControlTasks } from "./jobsUi";
import { useTaskThread } from "./useTaskThread";

const NO_JOBS = Atom.make(AsyncResult.initial<JobsSnapshot, never>(false));

/** True while a task's sub agent is only watched: its task lead directs it. */
export function useWatchingSubAgent(
  threadRef: ScopedThreadRef | null,
  lineage: EnvironmentThreadShell["lineage"] | undefined,
): boolean {
  // Selecting one boolean keeps the chat still while the jobs change.
  const jobs =
    threadRef !== null && lineage?.relationshipToParent === "subagent" && lineage.sideChat !== true
      ? serverEnvironment.jobsLive({ environmentId: threadRef.environmentId, input: {} })
      : null;
  const underTask = useAtomValue(
    jobs ?? NO_JOBS,
    (value) =>
      Option.getOrUndefined(AsyncResult.value(value))?.tasks.some(
        ({ threadId, steppedIn }) =>
          threadId !== null &&
          (threadId === lineage?.parentThreadId || threadId === lineage?.rootThreadId) &&
          !steppedIn?.includes(threadRef!.threadId),
      ) ?? false,
  );
  return underTask;
}

/** Takes the composer's place until the user chooses to talk to the sub agent. */
export function WatchingBar({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const found = useTaskThread(threadRef);
  const control = useControlTasks(threadRef.environmentId);
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border bg-card py-2 ps-4 pe-2 text-sm text-muted-foreground">
      <span>{gt`Watching. The task lead directs this agent.`}</span>
      <Button
        size="sm"
        variant="secondary"
        disabled={found === null}
        onClick={() =>
          found &&
          void control([found.task], "step_in", undefined, { threadId: threadRef.threadId })
        }
      >
        {gt`Step in`}
      </Button>
    </div>
  );
}
