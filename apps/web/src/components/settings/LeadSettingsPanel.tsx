import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

type PermissionKey = "leadStartJobs" | "leadPushCode" | "leadDeleteFiles" | "leadCloseProcesses";

const MEMORY_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];

function useReset() {
  const updateSettings = useUpdateScopedSettings();
  const gt = useGT();
  return (key: keyof ServerSettings, value: ServerSettings[keyof ServerSettings], title: string) =>
    value !== DEFAULT_SERVER_SETTINGS[key] ? (
      <SettingResetButton
        ariaLabel={gt`Reset ${{ title }} to default`}
        onClick={() => updateSettings({ [key]: DEFAULT_SERVER_SETTINGS[key] })}
      />
    ) : null;
}

function ChoiceControl<Value extends string>({
  label,
  value,
  choices,
  onChange,
  className = "w-full sm:w-44",
}: {
  className?: string;
  label: string;
  value: Value;
  choices: ReadonlyArray<readonly [Value, string]>;
  onChange: (value: Value) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const chosen = choices.find(([choice]) => choice === next);
        if (chosen) onChange(chosen[0]);
      }}
    >
      <SelectTrigger size="sm" className={className} aria-label={label}>
        <SelectValue>{choices.find(([choice]) => choice === value)?.[1]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {choices.map(([choice, text]) => (
          <SelectItem hideIndicator key={choice} value={choice}>
            {text}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
/** A week that starts on a Sunday, to name days in the user's language. */
const dayName = (day: number) =>
  new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: "short" });
const hourName = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** When the Chief looks over its task leads without being asked. */
function RoundsSection() {
  const gt = useGT();
  const { leadRounds, workDays, workStartHour, workEndHour } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const reset = useReset();
  const roundsTitle = gt`Look over the tasks every 30 minutes`;
  const daysTitle = gt`Working days`;
  const hoursTitle = gt`Working hours`;
  const hours = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => {
      const hour = from + index;
      return [String(hour), hourName(hour)] as const;
    });
  return (
    <SettingsSection
      id="lead-rounds"
      title={gt`Rounds`}
      description={gt`Questions and results reach the Chief at any hour.`}
    >
      <SettingsRow
        serverScoped
        settingKeys={["leadRounds"]}
        title={roundsTitle}
        description={gt`Only in working hours, and only when the Chief is free`}
        resetAction={reset("leadRounds", leadRounds, roundsTitle)}
        control={
          <Switch
            checked={leadRounds}
            aria-label={roundsTitle}
            onCheckedChange={(checked) => updateSettings({ leadRounds: checked })}
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["workDays"]}
        title={daysTitle}
        resetAction={
          workDays.join() === DEFAULT_SERVER_SETTINGS.workDays.join() ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ title: daysTitle }} to default`}
              onClick={() => updateSettings({ workDays: DEFAULT_SERVER_SETTINGS.workDays })}
            />
          )
        }
        control={
          <div role="group" aria-label={daysTitle} className="flex flex-wrap gap-1">
            {WEEK.map((day) => {
              const on = workDays.includes(day);
              return (
                <Button
                  key={day}
                  size="xs"
                  variant={on ? "secondary" : "ghost-muted"}
                  aria-pressed={on}
                  onClick={() =>
                    updateSettings({
                      workDays: on
                        ? workDays.filter((entry) => entry !== day)
                        : [...workDays, day].toSorted(),
                    })
                  }
                >
                  {dayName(day)}
                </Button>
              );
            })}
          </div>
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["workStartHour", "workEndHour"]}
        title={hoursTitle}
        resetAction={
          workStartHour === DEFAULT_SERVER_SETTINGS.workStartHour &&
          workEndHour === DEFAULT_SERVER_SETTINGS.workEndHour ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ title: hoursTitle }} to default`}
              onClick={() =>
                updateSettings({
                  workStartHour: DEFAULT_SERVER_SETTINGS.workStartHour,
                  workEndHour: DEFAULT_SERVER_SETTINGS.workEndHour,
                })
              }
            />
          )
        }
        control={
          <div className="flex items-center gap-2">
            <ChoiceControl
              className="w-28 min-w-0"
              label={gt`Work starts`}
              value={String(workStartHour)}
              choices={hours(0, workEndHour - 1)}
              onChange={(next) => updateSettings({ workStartHour: Number(next) })}
            />
            <span className="text-note text-muted-foreground">{gt`to`}</span>
            <ChoiceControl
              className="w-28 min-w-0"
              label={gt`Work ends`}
              value={String(workEndHour)}
              choices={hours(workStartHour + 1, 24)}
              onChange={(next) => updateSettings({ workEndHour: Number(next) })}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

function PermissionRow({
  settingKey,
  title,
  description,
}: {
  settingKey: PermissionKey;
  title: string;
  description: string;
}) {
  const gt = useGT();
  const value = useScopedSettings()[settingKey];
  const updateSettings = useUpdateScopedSettings();
  const reset = useReset();

  return (
    <SettingsRow
      serverScoped
      settingKeys={[settingKey]}
      title={title}
      description={description}
      resetAction={reset(settingKey, value, title)}
      control={
        <ChoiceControl
          label={title}
          value={value}
          choices={[
            ["ask", gt`Ask me`],
            ["alone", gt`Do it alone`],
          ]}
          onChange={(next) => updateSettings({ [settingKey]: next })}
        />
      }
    />
  );
}

function FixedRow({ title, description }: { title: string; description: string }) {
  const gt = useGT();
  return (
    <SettingsRow
      title={title}
      description={description}
      control={<span className="text-note text-muted-foreground">{gt`Always ask`}</span>}
    />
  );
}

function ToggleRow({
  settingKey,
  title,
  description,
}: {
  settingKey: "leadReviewsCode" | "leadStartsAgents";
  title: string;
  description: ReactNode;
}) {
  const value = useScopedSettings()[settingKey];
  const updateSettings = useUpdateScopedSettings();
  const reset = useReset();

  return (
    <SettingsRow
      serverScoped
      settingKeys={[settingKey]}
      title={title}
      description={description}
      resetAction={reset(settingKey, value, title)}
      control={
        <Switch
          checked={value}
          aria-label={title}
          onCheckedChange={(checked) => updateSettings({ [settingKey]: checked })}
        />
      }
    />
  );
}

export function LeadSettingsPanel() {
  const gt = useGT();
  const { memoryKeepFreeGb, leadJobOrder } = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const reset = useReset();
  const memoryTitle = gt`Keep memory free for me`;
  const orderTitle = gt`Which job goes first`;

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="lead-approvals"
        title={gt`What the Chief may do alone`}
        description={gt`Task management never asks. These steps can't be undone, so choose what happens.`}
      >
        <PermissionRow
          settingKey="leadStartJobs"
          title={gt`Start a new job`}
          description={gt`Ask me: you approve the plan once`}
        />
        <PermissionRow
          settingKey="leadPushCode"
          title={gt`Push code`}
          description={gt`Others can see it`}
        />
        <FixedRow title={gt`Send a message`} description={gt`Emails and chats`} />
        <PermissionRow
          settingKey="leadDeleteFiles"
          title={gt`Delete files`}
          description={gt`Outside the job's workspace`}
        />
        <FixedRow title={gt`Spend money`} description={gt`Bookings and paid services`} />
        <PermissionRow
          settingKey="leadCloseProcesses"
          title={gt`Close old processes`}
          description={gt`Never apps in use`}
        />
      </SettingsSection>

      <RoundsSection />

      <SettingsSection
        title={gt`Limits`}
        description={gt`These stop one job from using everything.`}
      >
        <SettingsRow
          serverScoped
          settingKeys={["memoryKeepFreeGb"]}
          title={memoryTitle}
          description={gt`Tasks wait when less is free`}
          resetAction={reset("memoryKeepFreeGb", memoryKeepFreeGb, memoryTitle)}
          control={
            <ChoiceControl
              label={memoryTitle}
              value={String(memoryKeepFreeGb)}
              choices={MEMORY_CHOICES.map((size) => [String(size), gt`${size} GB`] as const)}
              onChange={(next) => updateSettings({ memoryKeepFreeGb: Number(next) })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={gt`How it works`}>
        <ToggleRow
          settingKey="leadReviewsCode"
          title={gt`Review every code change`}
          description={gt`A second agent checks it before the tests`}
        />
        <ToggleRow
          settingKey="leadStartsAgents"
          title={gt`Start new agents, threads and workflows`}
          description={gt`As the job needs, within free memory`}
        />
        <SettingsRow
          serverScoped
          settingKeys={["leadJobOrder"]}
          title={orderTitle}
          resetAction={reset("leadJobOrder", leadJobOrder, orderTitle)}
          control={
            <ChoiceControl
              label={orderTitle}
              value={leadJobOrder}
              choices={[
                ["lead", gt`Chief decides`],
                ["oldest", gt`Oldest first`],
                ["newest", gt`Newest first`],
              ]}
              onChange={(next) => updateSettings({ leadJobOrder: next })}
            />
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
