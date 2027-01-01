import { useEffect } from "react";
import { create } from "zustand";

import { persistClientSettingsPatch } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";

export const useThreadListSlotStore = create<{ readonly slot: HTMLElement | null }>(() => ({
  slot: null,
}));

// Stable, so React does not detach and reattach the slot on every render.
function attachSlot(node: HTMLDivElement | null) {
  if (node === null) return undefined;
  useThreadListSlotStore.setState({ slot: node });
  return () => {
    if (useThreadListSlotStore.getState().slot === node) {
      useThreadListSlotStore.setState({ slot: null });
    }
  };
}

const GROUPED_ONCE_KEY = "eir:thread-list-grouped-once";

/** Where the app shell shows its thread list. Mount at most one at a time. */
export function ThreadListSlot({ className }: { readonly className?: string }) {
  // The list is grouped by project here. Switched on once, so turning it off in Labs sticks.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-time write to persisted client settings
  useEffect(() => {
    if (localStorage.getItem(GROUPED_ONCE_KEY) !== null) return;
    localStorage.setItem(GROUPED_ONCE_KEY, "1");
    void persistClientSettingsPatch({ boringSidebarEnabled: true });
  }, []);

  return <div ref={attachSlot} className={cn("flex min-h-0 flex-col", className)} />;
}
