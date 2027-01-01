import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

/** The same switch as the release check on the Schedules page. */
export function ReleaseCheckRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const repository = useEnvironmentSettings(
    environmentId,
    (settings) => settings.upstreamReleaseRepository,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  return (
    <SettingsRow
      title={gt`Look for a new release`}
      description={gt`Every 24 hours. You are told when there is one.`}
      control={
        <Switch
          aria-label={gt`Look for a new release`}
          checked={repository !== ""}
          disabled={!canSave}
          onCheckedChange={(next) =>
            updateSettings({
              upstreamReleaseRepository: next
                ? DEFAULT_UNIFIED_SETTINGS.upstreamReleaseRepository
                : "",
            })
          }
        />
      }
    />
  );
}
