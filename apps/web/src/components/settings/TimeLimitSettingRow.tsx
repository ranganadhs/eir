import { TIME_LIMIT_LABELS, TIME_LIMIT_SETTINGS } from "@t3tools/client-runtime/time-limits";
import type { TimeLimitSettingKey } from "@t3tools/client-runtime/time-limits";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const SEARCH_IDS = {
  agentIdleTimeout: "close-idle-agents",
  stuckRetryTimeout: "stop-stuck-retry",
  secretRequestTimeout: "secret-request-limit",
  agentBrowserTabIdleTimeout: "close-idle-agent-tabs",
} as const satisfies Record<TimeLimitSettingKey, string>;

export function TimeLimitSettingRow({ settingKey }: { readonly settingKey: TimeLimitSettingKey }) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const value = settings[settingKey];
  const { description, options } = TIME_LIMIT_SETTINGS[settingKey];
  const title = setting(SEARCH_IDS[settingKey]).title;

  return (
    <SettingsRow
      serverScoped
      settingKeys={[settingKey]}
      {...setting(SEARCH_IDS[settingKey])}
      description={messages(description)}
      resetAction={
        value !== DEFAULT_SERVER_SETTINGS[settingKey] ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${title} to default`}
            onClick={() => updateSettings({ [settingKey]: DEFAULT_SERVER_SETTINGS[settingKey] })}
          />
        ) : null
      }
      control={
        <Select
          value={value}
          onValueChange={(next) => {
            const chosen = options.find((option) => option === next);
            if (chosen !== undefined) updateSettings({ [settingKey]: chosen });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={title}>
            <SelectValue>{messages(TIME_LIMIT_LABELS[value])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {options.map((option) => (
              <SelectItem hideIndicator key={option} value={option}>
                {messages(TIME_LIMIT_LABELS[option])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
