import { episodeToAnnounce } from "@t3tools/client-runtime/memory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MemoryStatus } from "@t3tools/contracts/memory";
import type { AnyRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { serverEnvironment } from "../../state/server";
import { hasDesktopNotifications } from "../../threadNotifications";
import { toastManager } from "../ui/toast";

const announcedKey = (environmentId: EnvironmentId) => `eir:memory-episode:${environmentId}`;

async function announce(environmentId: EnvironmentId, status: MemoryStatus, router: AnyRouter) {
  const stored = localStorage.getItem(announcedKey(environmentId));
  const episode = episodeToAnnounce(status, stored === null ? null : Number(stored));
  if (episode === null) return;
  localStorage.setItem(announcedKey(environmentId), String(episode));

  const m = await getMessages();
  const title = m(msg("This machine is low on memory"));
  const description = m(msg("See which old processes can be closed."));
  const open = () => void router.navigate({ to: "/memory" });

  if (document.visibilityState === "visible" && document.hasFocus()) {
    const toastId = toastManager.add({
      type: "warning",
      title,
      description,
      actionProps: {
        children: m(msg("Open memory")),
        onClick: () => {
          toastManager.close(toastId);
          open();
        },
      },
    });
    return;
  }
  if (
    !hasDesktopNotifications(getClientSettings().notificationMode) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return;
  }
  try {
    const notification = new Notification(title, { body: description, tag: "eir-memory" });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      open();
    });
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
  }
}

/** One notification each time the primary machine's memory leaves normal. */
export function startMemoryNotifications(registry: AtomRegistry.AtomRegistry, router: AnyRouter) {
  let unsubscribeStatus = () => {};
  registry.subscribe(
    primaryEnvironmentIdAtom,
    (environmentId) => {
      unsubscribeStatus();
      unsubscribeStatus =
        environmentId === null
          ? () => {}
          : registry.subscribe(
              serverEnvironment.memoryStatusLive({ environmentId, input: {} }),
              (result) => {
                const status = Option.getOrNull(AsyncResult.value(result));
                if (status) void announce(environmentId, status, router);
              },
              { immediate: true },
            );
    },
    { immediate: true },
  );
}
