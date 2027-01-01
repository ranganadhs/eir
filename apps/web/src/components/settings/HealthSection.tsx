import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function HealthRow({
  good,
  name,
  detail,
  action,
}: {
  readonly good: boolean;
  readonly name: string;
  readonly detail: string;
  readonly action?: ReactNode;
}) {
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-3">
          {good ? (
            <CircleCheckIcon aria-hidden className="size-4 text-success" />
          ) : (
            <CircleAlertIcon aria-hidden className="size-4 text-warning" />
          )}
          {name}
        </span>
      }
      description={detail}
      control={
        <span className="flex items-center gap-3 text-sm font-medium">
          {good ? <T>Good</T> : <T>Needs a look</T>}
          {action}
        </span>
      }
    />
  );
}

/** Whether the parts Eir depends on answer. */
export function HealthSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const jobs = useEnvironmentQuery(serverEnvironment.jobsLive({ environmentId, input: {} }));
  const meetings = useEnvironmentQuery(
    serverEnvironment.meetingsLive({ environmentId, input: {} }),
  );
  const count = (...states: ReadonlyArray<string>) =>
    jobs.data?.tasks.filter((task) => states.includes(task.state)).length ?? 0;
  const active = count("allocated", "running", "checking");
  const waiting = count("queued", "retrying", "waiting_for_approval", "waiting_for_user");
  const gmail = meetings.data?.sources.find((source) => source.source === "email");

  return (
    <SettingsSection title={gt`Health`}>
      <HealthRow
        good={jobs.error === null}
        name={gt`Task queue`}
        detail={
          jobs.error ??
          (jobs.data === null
            ? gt`Loading…`
            : jobs.data.held
              ? gt`Stopped. Nothing new starts.`
              : gt`${{ active }} active, ${{ waiting }} waiting`)
        }
      />
      {gmail === undefined || !gmail.connected ? null : (
        <HealthRow
          good={gmail.error === null}
          name="Gmail"
          detail={gmail.error ?? gt`Connected`}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void navigate({ to: "/settings/google" })}
            >
              <T>Open</T>
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}
