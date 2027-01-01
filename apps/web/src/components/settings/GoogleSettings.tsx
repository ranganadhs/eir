import type { GoogleSnapshot } from "@t3tools/contracts/google";
import { T, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { GoogleBrowserSection } from "../google/GoogleBrowserSection";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ClientFileButton, GoogleSetupSteps } from "../google/GoogleSetupSteps";
import { GoogleSignInWaiting } from "../google/GoogleSignInWaiting";
import { useGoogle } from "../google/useGoogle";
import { MeetingSourceRow } from "../meetings/MeetingSources";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const APPS = { gmail: "Gmail", chat: "Chat", calendar: "Calendar", drive: "Drive" } as const;

function AccountRow({
  google,
  busy,
  allowed,
  onConnect,
  act,
}: {
  readonly google: GoogleSnapshot;
  readonly busy: boolean;
  readonly allowed: boolean;
  readonly onConnect: () => void;
  readonly act: ReturnType<typeof useGoogle>["act"];
}) {
  const gt = useGT();
  const { connected, expired, account } = google;
  const apps = google.services.map((app) => APPS[app]).join(", ");
  const Icon = expired ? TriangleAlertIcon : connected ? CircleCheckIcon : CircleDashedIcon;
  return (
    <div className="grid gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Icon
          aria-hidden
          className={
            expired
              ? "size-4 shrink-0 text-warning"
              : connected
                ? "size-4 shrink-0 text-success-foreground"
                : "size-4 shrink-0 text-muted-foreground"
          }
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {connected ? (account ?? gt`Google account`) : <T>No Google account</T>}
          </p>
          <p className="text-xs text-muted-foreground">
            {expired ? (
              <T>
                The sign-in has expired. Work accounts ask again now and then, and apps in “Testing”
                every 7 days.
              </T>
            ) : connected ? (
              apps === "" ? (
                <T>Connected</T>
              ) : (
                gt`Connected: ${{ apps }}`
              )
            ) : (
              <T>One sign-in for Gmail, Chat, Calendar and Drive.</T>
            )}
          </p>
        </div>
        {connected ? (
          <>
            {expired ? (
              <Button
                size="sm"
                variant="warning"
                disabled={busy || !allowed}
                onClick={() => void act({ action: "sign-in" })}
              >
                <T>Sign in again</T>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy || !allowed}
              onClick={() => void act({ action: "disconnect" })}
            >
              <T>Disconnect</T>
            </Button>
          </>
        ) : (
          <Button size="sm" variant="warning" disabled={busy || !allowed} onClick={onConnect}>
            <T>Connect Google</T>
          </Button>
        )}
      </div>
      {connected && google.authorizationUrl !== null ? (
        <GoogleSignInWaiting url={google.authorizationUrl} busy={busy} act={act} />
      ) : null}
    </div>
  );
}

export function GoogleSettingsPanel() {
  const gt = useGT();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const environmentId = useSettingsScope().environment?.environmentId ?? null;
  const { google, error, busy, allowed, act } = useGoogle(environmentId);
  const { data: meetings } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.meetingsLive({ environmentId, input: {} }),
  );
  const gmail = meetings?.sources.find((source) => source.source === "email");
  // A sign-in made before `gws`, with its own saved client. It keeps working.
  const older = gmail !== undefined && gmail.via === undefined && !gmail.needsClient;
  const [asked, setAsked] = useState(false);
  const setup = google !== null && !google.connected && (asked || google.authorizationUrl !== null);

  const connect = () => {
    setAsked(true);
    // Everything may already be in place, and then there are no steps to show.
    if (google?.installed && google.hasClient) void act({ action: "sign-in" });
  };
  const toggles = [
    { key: "messagesRead", title: gt`Read emails` },
    { key: "messagesSend", title: gt`Send emails after my yes` },
    { key: "messagesReadChat", title: gt`Read chats`, note: google?.chatError },
    { key: "messagesSendChat", title: gt`Send chats after my yes` },
  ] as const;

  return (
    <SettingsPageContainer>
      <GoogleBrowserSection />
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
          <ChevronRightIcon
            aria-hidden
            className="size-4 transition-transform group-data-[panel-open]:rotate-90"
          />
          <T>Advanced: your own Google Cloud app</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="mt-6 grid gap-6">
            <SettingsSection
              title={gt`Connected account`}
              description={gt`Personal or work. One account at a time for now.`}
            >
              {google !== null ? (
                <AccountRow
                  google={google}
                  busy={busy !== null}
                  allowed={allowed}
                  onConnect={connect}
                  act={act}
                />
              ) : (
                <SettingsRow
                  title={gt`Google`}
                  description={
                    error ?? (environmentId === null ? gt`Pick one machine.` : gt`Loading…`)
                  }
                />
              )}
              {error !== null && google !== null ? (
                <p role="alert" className="px-4 pb-3 text-xs text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </SettingsSection>
            {setup ? (
              <SettingsSection title={gt`Connect Google`}>
                <GoogleSetupSteps
                  google={google}
                  busy={busy !== null}
                  disabled={!allowed}
                  act={act}
                />
              </SettingsSection>
            ) : null}
            {older && environmentId !== null ? (
              <SettingsSection
                title={gt`Gmail sign-in from before`}
                description={gt`Used for email and meeting notes until you connect Google above.`}
              >
                <MeetingSourceRow environmentId={environmentId} state={gmail} />
              </SettingsSection>
            ) : null}
            <SettingsSection title={gt`What Eir can do`}>
              {toggles.map((toggle) => (
                <SettingsRow
                  key={toggle.key}
                  serverScoped
                  settingKeys={[toggle.key]}
                  title={toggle.title}
                  description={"note" in toggle ? (toggle.note ?? undefined) : undefined}
                  control={
                    <ScopedSwitch
                      settingKeys={[toggle.key]}
                      aria-label={toggle.title}
                      checked={settings[toggle.key]}
                      onCheckedChange={(checked) => update({ [toggle.key]: Boolean(checked) })}
                    />
                  }
                />
              ))}
            </SettingsSection>
            {google?.hasClient ? (
              <SettingsSection
                title={gt`Google app details`}
                description={gt`Your own Google Cloud project, set up once.`}
              >
                <SettingsRow
                  title={gt`Client file`}
                  description={gt`Saved on this machine`}
                  control={
                    <ClientFileButton
                      label={gt`Replace`}
                      disabled={busy !== null || !allowed}
                      onText={(json) => void act({ action: "save-client", json })}
                    />
                  }
                />
              </SettingsSection>
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </SettingsPageContainer>
  );
}
