import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function ShortenOutputSettingRow() {
  return useOptionalSettingsScope() === null ? null : <ScopedShortenOutputSettingRow />;
}

function ScopedShortenOutputSettingRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { cleanToolOutput } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <SettingsRow
      serverScoped
      settingKeys={["cleanToolOutput"]}
      {...setting("shorten-long-output")}
      description={gt`Agents read long command output without its repeated lines and progress bars. Errors always stay. You still see all of it.`}
      resetAction={
        cleanToolOutput !== DEFAULT_SERVER_SETTINGS.cleanToolOutput ? (
          <SettingResetButton
            ariaLabel={gt`Reset shorten long output to default`}
            onClick={() =>
              updateSettings({ cleanToolOutput: DEFAULT_SERVER_SETTINGS.cleanToolOutput })
            }
          />
        ) : null
      }
      control={
        <ScopedSwitch
          settingKeys={["cleanToolOutput"]}
          checked={cleanToolOutput}
          onCheckedChange={(checked) => updateSettings({ cleanToolOutput: checked })}
          aria-label={gt`Shorten long output for agents`}
        />
      }
    />
  );
}
