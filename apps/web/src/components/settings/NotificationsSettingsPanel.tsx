import { T, useGT } from "gt-react";

import { isElectron } from "../../env";
import { Switch } from "../ui/switch";
import { NotificationSettings } from "./NotificationSettings";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function NotificationsSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsPageContainer>
      <SettingsSection id="notifications" title={gt`Tell me when`}>
        <NotificationSettings />
        <SettingsRow
          {...setting("notifications-only-when-needed")}
          description={<T>Approvals, questions and failures. Finished turns stay quiet.</T>}
          control={
            <Switch
              checked={settings.notificationsOnlyWhenNeeded}
              disabled={settings.notificationMode === "off"}
              onCheckedChange={(checked) =>
                updateSettings({ notificationsOnlyWhenNeeded: checked })
              }
              aria-label={gt`Only when a thread needs you`}
            />
          }
        />
        <SettingsRow
          {...setting("in-app-notifications")}
          description={
            <T>
              Show a toast when another thread finishes, fails, or needs input or approval while
              this app has focus.
            </T>
          }
          control={
            <Switch
              checked={settings.inAppNotificationsEnabled}
              onCheckedChange={(checked) => updateSettings({ inAppNotificationsEnabled: checked })}
              aria-label={gt`In-app notifications`}
            />
          }
        />
        {isElectron ? (
          <SettingsRow
            {...setting("host-request-notifications")}
            description={
              <T>
                Show a notification when a machine asks to join. Dismissing or rejecting a request
                silences new notifications for 24 hours.
              </T>
            }
            control={
              <Switch
                checked={settings.hostRequestNotificationsEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ hostRequestNotificationsEnabled: checked })
                }
                aria-label={gt`Eir Connect join requests`}
              />
            }
          />
        ) : null}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
