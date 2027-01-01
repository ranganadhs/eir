import { create } from "zustand";

/** Below this the task's side panel is a sheet. */
export const TASK_ASIDE_WIDE = "(min-width: 1100px)";

export const useTaskAsideStore = create<{ readonly sheetOpen: boolean }>(() => ({
  sheetOpen: false,
}));
