import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolvePastedPath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { serverEnvironment } from "../../state/server";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const UNUSED_DAYS = [0, 7, 30, 90] as const;

/** The settings behind the Workspaces page; they belong to one machine. */
export function WorkspaceSettingsSections({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const daysLabel = (days: number) => (days === 0 ? gt`None` : gt`After ${{ count: days }} days`);
  return (
    <>
      <SettingsSection id="new-workspaces" title={gt`New workspaces`}>
        <SettingsRow
          title={gt`Default folder`}
          description={gt`Empty means the work folder in your home folder. Adding a project starts here too.`}
          control={
            <DraftInput
              size="sm"
              dir="ltr"
              spellCheck={false}
              className="w-full sm:w-80"
              disabled={!canSave}
              aria-label={gt`Default folder`}
              placeholder="~/work"
              value={settings.addProjectBaseDirectory}
              normalizeDraft={resolvePastedPath}
              onCommit={(next) => updateSettings({ addProjectBaseDirectory: next })}
            />
          }
        />
        <SettingsRow
          title={gt`Folder names`}
          description={gt`A short name made from the title, such as fix-checkout-timeout`}
        />
        <SettingsRow
          title={gt`Start from`}
          description={gt`A fresh copy of each repository's main branch, on a new branch`}
        />
      </SettingsSection>
      <SettingsSection id="workspace-cleanup" title={gt`Cleaning up`}>
        <SettingsRow
          title={gt`When work is settled`}
          description={gt`You are asked to remove the workspace, only when nothing in it is unsaved`}
          control={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void navigate({ to: "/workspaces" })}
            >
              <T>Show workspaces</T>
            </Button>
          }
        />
        <SettingsRow
          title={gt`Offer to remove unused workspaces`}
          description={gt`Nothing is ever removed without your yes.`}
          control={
            <Select
              value={String(settings.unusedWorkspaceDays)}
              disabled={!canSave}
              onValueChange={(value) => updateSettings({ unusedWorkspaceDays: Number(value ?? 0) })}
            >
              <SelectTrigger
                size="sm"
                className="w-40"
                aria-label={gt`Offer to remove unused workspaces`}
              >
                <SelectValue>{daysLabel(settings.unusedWorkspaceDays)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {UNUSED_DAYS.map((days) => (
                  <SelectItem key={days} value={String(days)}>
                    {daysLabel(days)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          title={gt`Watch for new releases at`}
          description={gt`Looked at once a day. Leave empty to turn it off.`}
          control={
            <DraftInput
              size="sm"
              dir="ltr"
              spellCheck={false}
              className="w-full sm:w-80"
              disabled={!canSave}
              aria-label={gt`Watch for new releases at`}
              value={settings.upstreamReleaseRepository}
              onCommit={(next) => updateSettings({ upstreamReleaseRepository: next })}
            />
          }
        />
      </SettingsSection>
    </>
  );
}
