import type { DesktopGoogleState, GoogleBrowserApp } from "@t3tools/contracts/desktopGoogle";
import { readyClaudeSelection, TRIAGE_MODEL } from "@t3tools/contracts/lead";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { usePrimarySettings, useUpdatePrimarySettings } from "../../hooks/useSettings";
import { useTextGenerationTargets } from "../../textGenerators";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  usePrimaryEnvironment,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";

const APPS = [
  { app: "gmail", name: "Gmail" },
  { app: "chat", name: "Chat" },
  { app: "calendar", name: "Calendar" },
] as const;

/** The desktop app's Google windows, and what changes them. */
function useDesktopGoogle() {
  const bridge = window.desktopBridge?.google;
  const [state, setState] = useState<DesktopGoogleState | null>(null);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop process owns this state and pushes changes
  useEffect(() => {
    if (bridge === undefined) return;
    const stop = bridge.onState(setState);
    void bridge.getState().then(setState, () => setFailed(true));
    return stop;
  }, [bridge]);
  const run = (action: Promise<DesktopGoogleState | void>) => {
    setFailed(false);
    void action.then(
      (next) => next && setState(next),
      () => setFailed(true),
    );
  };
  return { bridge, state, failed, run };
}

function ModelRow() {
  const gt = useGT();
  const environment = usePrimaryEnvironment();
  const settings = usePrimarySettings();
  const update = useUpdatePrimarySettings();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers =
    (environment && providersByEnvironment.get(environment.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const targets = useTextGenerationTargets({
    environmentId: environment?.environmentId ?? null,
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [settings.googleModelSelection, settings.textGenerationModelSelection],
  });
  // The same order the server uses when none was chosen.
  const selection = resolveAppModelSelectionState(
    {
      ...settings,
      textGenerationModelSelection:
        settings.googleModelSelection ??
        readyClaudeSelection(targets.providers, TRIAGE_MODEL) ??
        settings.textGenerationModelSelection,
    },
    targets.providers,
  );
  return (
    <SettingsRow
      title={gt`Model`}
      description={gt`Reads each notification and decides what needs you.`}
      control={
        targets.entries.length === 0 ? (
          <span className="text-sm text-muted-foreground">
            <T>No model is ready.</T>
          </span>
        ) : (
          <ProviderModelPicker
            environmentId={environment?.environmentId ?? null}
            activeInstanceId={selection.instanceId}
            model={selection.model}
            lockedProvider={null}
            instanceEntries={targets.entries}
            modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
              settings,
              targets.providers,
              selection.instanceId,
              selection.model,
            )}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onInstanceModelChange={(instanceId, model) =>
              update({
                googleModelSelection: createModelSelection(
                  instanceId,
                  model,
                  pickModelSelection(selection, instanceId, model).options,
                ),
              })
            }
          />
        )
      }
    />
  );
}

function Steps({ app }: { readonly app: GoogleBrowserApp }) {
  if (app === "gmail") {
    return (
      <T>
        Open settings, choose “New mail notifications on” under Desktop notifications, then Save
        changes.
      </T>
    );
  }
  if (app === "chat") {
    return <T>Open settings, then under the gear, Notifications, allow chat notifications.</T>;
  }
  return (
    <T>
      Open settings, then under Notification settings, set notifications to “Desktop notifications”.
    </T>
  );
}

/** One sign-in on Google's own page, and which sites may tell Eir about new things. */
export function GoogleBrowserSection() {
  const gt = useGT();
  const { bridge, state, failed, run } = useDesktopGoogle();

  if (bridge === undefined) {
    return (
      <SettingsSection title={gt`Google in Eir`}>
        <SettingsRow
          title={gt`Sign in with Google`}
          description={gt`This needs the Eir desktop app.`}
        />
      </SettingsSection>
    );
  }
  const signedIn = state?.signedIn === true;
  const account = state?.account;
  const expired = signedIn && state.sites.some((site) => site.page === "signed-out");
  return (
    <SettingsSection
      title={gt`Google in Eir`}
      description={gt`Eir keeps these sites open and hears their notifications. It never sees your password.`}
    >
      <SettingsRow
        title={
          !signedIn ? (
            gt`Not signed in`
          ) : account ? (
            <T>
              Signed in as <Var>{account}</Var>
            </T>
          ) : (
            gt`Signed in`
          )
        }
        description={expired ? gt`Google asks you to sign in again.` : undefined}
        control={
          <>
            {!signedIn || expired ? (
              <Button size="sm" disabled={state === null} onClick={() => run(bridge.signIn())}>
                <T>Sign in with Google</T>
              </Button>
            ) : null}
            {signedIn ? (
              <Button size="sm" variant="destructive-outline" onClick={() => run(bridge.signOut())}>
                <T>Sign out</T>
              </Button>
            ) : null}
          </>
        }
      />
      <ModelRow />
      {APPS.map(({ app, name }) => {
        const chosen = state?.apps.includes(app) === true;
        const site = state?.sites.find((entry) => entry.app === app);
        return (
          <SettingsRow
            key={app}
            title={name}
            description={
              !chosen || !signedIn || site === undefined ? undefined : site.page ===
                "signed-out" ? (
                gt`Needs attention: sign in again.`
              ) : site.notifiedAt !== null ? (
                gt`Notifications on.`
              ) : (
                <>
                  <T>Not confirmed until its first notification arrives.</T> <Steps app={app} />
                </>
              )
            }
            control={
              <>
                {chosen && signedIn ? (
                  <Button size="sm" variant="outline" onClick={() => run(bridge.show(app))}>
                    <T>Open settings</T>
                  </Button>
                ) : null}
                <Switch
                  aria-label={name}
                  disabled={state === null}
                  checked={chosen}
                  onCheckedChange={(checked) =>
                    run(
                      bridge.setApps(
                        APPS.map((entry) => entry.app).filter((other) =>
                          other === app ? checked : state?.apps.includes(other),
                        ),
                      ),
                    )
                  }
                />
              </>
            }
          />
        );
      })}
      {failed ? (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive-foreground">
          <T>That did not work. Try again.</T>
        </p>
      ) : null}
    </SettingsSection>
  );
}
