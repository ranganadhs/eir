import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { toastManager } from "../ui/toast";

/** Says once, from any page, that there is a new release. */
export function UpstreamReleaseCoordinator() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  const { data } = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.upstreamReleaseLive({ environmentId, input: {} }),
  );
  const tag = data?.release?.tag ?? null;
  const announce = useEffectEvent((version: string) =>
    toastManager.add({
      type: "info",
      title: gt`New release: ${{ version }}`,
      actionProps: {
        children: gt`Show notes`,
        onClick: () => void navigate({ to: "/workspaces" }),
      },
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps an imperative toast in step with the notice
  useEffect(() => {
    if (tag === null) return;
    const toast = announce(tag);
    return () => toastManager.close(toast);
  }, [tag]);
  return null;
}
