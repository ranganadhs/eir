import * as Schema from "effect/Schema";

import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";

export const QUIET_UNTIL_KEY = "eir:quiet-until";
/** Schedules "Stop everything" switched off, so "Start again" switches the same ones back on. */
export const PAUSED_SCHEDULES_KEY = "eir:paused-schedules";

export const useQuietUntil = () => useLocalStorage(QUIET_UNTIL_KEY, 0, Schema.Finite);

/** Whether the user asked for quiet, so notifications stay silent. */
export function isQuietNow(now: number = Date.now()): boolean {
  try {
    return (getLocalStorageItem(QUIET_UNTIL_KEY, Schema.Finite) ?? 0) > now;
  } catch {
    return false;
  }
}
