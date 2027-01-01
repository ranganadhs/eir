import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpCircleIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleIcon,
  PlusIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { agentState, weekUsedPercent } from "./agentsList.logic";
import { type ProjectOverrideControl, providerInstanceView } from "./ProviderInstanceParts";

function Row({
  icon,
  title,
  description,
  detail,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly detail?: ReactNode;
  readonly action: ReactNode;
}) {
  return (
    <div data-slot="settings-row" className="flex items-center gap-3 px-4 py-3">
      {icon}
      <div className="min-w-0 flex-1">
        <p dir="auto" className="truncate text-sm font-medium">
          {title}
        </p>
        <p className="truncate text-xs text-muted-foreground">{description}</p>
      </div>
      {detail}
      {action}
    </div>
  );
}

export function AgentListRow({
  instance,
  provider,
  projectOverride,
  isUpdateDispatching,
  onOpen,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly provider: ServerProvider | undefined;
  readonly projectOverride: Pick<ProjectOverrideControl, "effectiveEnabled" | "mixed"> | undefined;
  readonly isUpdateDispatching: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, enabled, summary, version } = providerInstanceView(
    { instance, provider, projectOverride, isUpdateDispatching },
    m,
  );
  const state = agentState(provider, enabled);
  const week = state === "ready" ? weekUsedPercent(provider) : null;
  const versionNotice = version.problem ?? version.advisory?.title;
  const action =
    state === "signedOut" ? gt`Sign in` : state === "notSetUp" ? gt`Set up` : gt`Manage`;
  return (
    <Row
      icon={
        state === "ready" ? (
          <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success" />
        ) : state === "notSetUp" ? (
          <CircleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
        )
      }
      title={name}
      description={version.progress ?? summary.account ?? summary.headline}
      detail={
        <>
          {versionNotice ? (
            <>
              <ArrowUpCircleIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="sr-only">{versionNotice}</span>
            </>
          ) : null}
          {week === null ? null : (
            <span className="shrink-0 text-xs font-medium tabular-nums">
              {gt`${{ percent: week }}% of week used`}
            </span>
          )}
        </>
      }
      action={
        <Button size="sm" variant="secondary" aria-label={`${action} ${name}`} onClick={onOpen}>
          {action}
        </Button>
      }
    />
  );
}

export function MoreAgentsRow({ onOpen }: { readonly onOpen: () => void }) {
  const gt = useGT();
  return (
    <Row
      icon={<PlusIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
      title={gt`More agents`}
      description={gt`Another account, or any agent from the open agent registry`}
      action={
        <Button size="sm" variant="secondary" onClick={onOpen}>
          {gt`Add provider`}
        </Button>
      }
    />
  );
}
