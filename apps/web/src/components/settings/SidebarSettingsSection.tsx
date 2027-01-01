import { DEFAULT_UNIFIED_SETTINGS, SidebarProjectSortOrder } from "@t3tools/contracts/settings";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import { useRef } from "react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  isProjectGroupingEnabled,
  projectGroupingModeFromToggle,
  readLastEnabledProjectGroupingMode,
  rememberEnabledProjectGroupingMode,
} from "./SettingsPanels.logic";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { SidebarNavigationSettings } from "./SidebarNavigationSettings";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const SIDEBAR_PROJECT_SORT_ORDER_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: msg("Last user message"),
  created_at: msg("Created at"),
  manual: msg("Manual"),
};
const isSidebarProjectSortOrder = Schema.is(SidebarProjectSortOrder);

/** The layout choices for the sidebar and the usage bars. */
export function SidebarSettingsSection() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const lastEnabledProjectGroupingMode = useRef<SidebarProjectGroupingMode>(
    readLastEnabledProjectGroupingMode(),
  );
  return (
    <SettingsSection id="sidebar" title={gt`Layout`}>
      <SidebarNavigationSettings />
      <SettingsRow
        {...setting("project-grouping")}
        description={<T>Combine matching repositories across environments.</T>}
        resetAction={
          settings.sidebarProjectGroupingMode !==
          DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode ? (
            <SettingResetButton
              ariaLabel={gt`Reset project grouping to default`}
              onClick={() =>
                updateSettings({
                  sidebarProjectGroupingMode: DEFAULT_UNIFIED_SETTINGS.sidebarProjectGroupingMode,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={isProjectGroupingEnabled(settings.sidebarProjectGroupingMode)}
            onCheckedChange={(checked) => {
              if (!checked && settings.sidebarProjectGroupingMode !== "separate") {
                lastEnabledProjectGroupingMode.current = settings.sidebarProjectGroupingMode;
                rememberEnabledProjectGroupingMode(settings.sidebarProjectGroupingMode);
              }
              updateSettings({
                sidebarProjectGroupingMode: projectGroupingModeFromToggle(
                  checked,
                  lastEnabledProjectGroupingMode.current,
                ),
              });
            }}
            aria-label={gt`Project grouping`}
          />
        }
      />
      <SettingsRow
        {...setting("project-order")}
        description={<T>Order of projects in the sidebar project picker and command palette.</T>}
        resetAction={
          settings.sidebarProjectSortOrder !== DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder ? (
            <SettingResetButton
              ariaLabel={gt`Reset project order to default`}
              onClick={() =>
                updateSettings({
                  sidebarProjectSortOrder: DEFAULT_UNIFIED_SETTINGS.sidebarProjectSortOrder,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.sidebarProjectSortOrder}
            onValueChange={(value) => {
              if (isSidebarProjectSortOrder(value)) {
                updateSettings({ sidebarProjectSortOrder: value });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-auto sm:min-w-44!"
              aria-label={gt`Project order`}
            >
              <SelectValue>
                {m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[settings.sidebarProjectSortOrder])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SidebarProjectSortOrder.literals.map((sortOrder) => (
                <SelectItem hideIndicator key={sortOrder} value={sortOrder}>
                  {m(SIDEBAR_PROJECT_SORT_ORDER_LABELS[sortOrder])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("working-shelf")}
        description={
          <T>
            Fold working and monitoring threads into a Working section. They return to the top of
            the inbox when they need you. The boring sidebar in Labs has no Working section.
          </T>
        }
        resetAction={
          settings.sidebarWorkingShelfEnabled !==
          DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset working section to default`}
              onClick={() =>
                updateSettings({
                  sidebarWorkingShelfEnabled: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarWorkingShelfEnabled}
            onCheckedChange={(checked) =>
              updateSettings({ sidebarWorkingShelfEnabled: Boolean(checked) })
            }
            aria-label={gt`Working section`}
          />
        }
      />
      <SettingsRow
        {...setting("usage-limits-show-used")}
        description={
          <T>
            Fill usage limit bars from 0% to 100% used instead of draining the remaining allowance.
          </T>
        }
        resetAction={
          settings.usageLimitsShowUsed !== DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed ? (
            <SettingResetButton
              ariaLabel={gt`Reset usage limit bar direction to default`}
              onClick={() =>
                updateSettings({
                  usageLimitsShowUsed: DEFAULT_UNIFIED_SETTINGS.usageLimitsShowUsed,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.usageLimitsShowUsed}
            onCheckedChange={(checked) => updateSettings({ usageLimitsShowUsed: Boolean(checked) })}
            aria-label={gt`Show usage consumed`}
          />
        }
      />
    </SettingsSection>
  );
}
