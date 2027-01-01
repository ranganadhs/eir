import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

import ThreadList from "../Sidebar";
import type { SidebarRouteReveal } from "../sidebar/routeReveal";
import { useThreadListSlotStore } from "./ThreadListSlot";

/**
 * Keeps the one thread list mounted on every page, because it owns the thread shortcuts.
 * It moves into the page's slot when there is one and waits out of sight otherwise.
 */
export function ThreadListHost({ routeReveal }: { readonly routeReveal: SidebarRouteReveal }) {
  const slot = useThreadListSlotStore((state) => state.slot);
  const [parking, setParking] = useState<HTMLDivElement | null>(null);
  const [host] = useState(() => {
    const node = document.createElement("div");
    node.className = "flex h-full min-h-0 flex-1 flex-col overflow-hidden";
    node.dataset.threadList = "";
    return node;
  });

  // Moving the node, not the portal target, keeps the list's state and subscriptions.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- places a DOM node this component owns into the slot another component rendered
  useLayoutEffect(() => {
    const target = slot ?? parking;
    if (target !== null && host.parentNode !== target) target.appendChild(host);
  }, [slot, parking, host]);

  return (
    <>
      <div ref={setParking} hidden />
      {createPortal(<ThreadList routeReveal={routeReveal} />, host)}
    </>
  );
}
