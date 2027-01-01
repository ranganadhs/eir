import { TIME_LIMIT_LABELS } from "@t3tools/client-runtime/time-limits";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MINUTES = [5, 10, 15, 30, 60];
const NONE = "none";

export function JobStallSettingRow() {
  const setting = useSearchableSetting()("check-silent-tasks");
  const gt = useGT();
  const messages = useMessages();
  const { jobStallMinutes } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const label = (minutes: number | null) =>
    minutes === null ? messages(TIME_LIMIT_LABELS.none) : gt`After ${minutes} minutes`;
  // Any number of minutes can be set outside this list, such as by an agent.
  const choices =
    jobStallMinutes === null || MINUTES.includes(jobStallMinutes)
      ? MINUTES
      : [...MINUTES, jobStallMinutes].toSorted((left, right) => left - right);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["jobStallMinutes"]}
      {...setting}
      description={gt`Look into a queued task whose agent shows nothing new, get it going again, or ask you. Commands that only wait are left alone.`}
      resetAction={
        jobStallMinutes !== DEFAULT_SERVER_SETTINGS.jobStallMinutes ? (
          <SettingResetButton
            ariaLabel={gt`Reset check silent tasks to default`}
            onClick={() =>
              updateSettings({ jobStallMinutes: DEFAULT_SERVER_SETTINGS.jobStallMinutes })
            }
          />
        ) : null
      }
      control={
        <Select
          value={jobStallMinutes === null ? NONE : String(jobStallMinutes)}
          onValueChange={(next) => {
            if (next !== null) {
              updateSettings({ jobStallMinutes: next === NONE ? null : Number(next) });
            }
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={setting.title}>
            <SelectValue>{label(jobStallMinutes)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {[null, ...choices].map((minutes) => (
              <SelectItem hideIndicator key={minutes ?? NONE} value={String(minutes ?? NONE)}>
                {label(minutes)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
