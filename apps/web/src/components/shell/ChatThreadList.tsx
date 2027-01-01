import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { useIsChiefThread, useTaskThread } from "../jobs/useTaskThread";
import { ThreadListSlot } from "./ThreadListSlot";

/** The thread list beside a conversation. The Chief's and a task's pages have their own side panel instead. */
export function ChatThreadList({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const wide = useMediaQuery("(min-width: 1100px)");
  const task = useTaskThread(threadRef);
  const chief = useIsChiefThread(threadRef);
  if (!wide || task !== null || chief) return null;
  return (
    <ThreadListSlot
      className={cn(
        "w-60 shrink-0 border-r bg-sidebar",
        isElectron && "pt-(--workspace-topbar-height)",
      )}
    />
  );
}
