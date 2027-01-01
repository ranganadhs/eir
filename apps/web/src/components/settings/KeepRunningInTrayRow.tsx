import { T, useGT } from "gt-react";

import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useNotificationMode } from "./useNotificationMode";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function KeepRunningInTrayRow() {
  const searchableSetting = useSearchableSetting();
  const { mode, setMode, requesting, permissionMessage } = useNotificationMode();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("keep-running-in-tray")}
      devicePreference
      description={
        navigator.platform.toLowerCase().includes("linux")
          ? gt`Closing the window keeps Eir running in the system tray, so agents and remote connections keep working. Open or quit it from the tray icon. If your desktop has no system tray, closing the window quits Eir.`
          : gt`Closing the window keeps Eir running in the system tray, so agents and remote connections keep working. Open or quit it from the tray icon.`
      }
      status={permissionMessage}
      control={
        <>
          {settings.keepRunningInTray && !hasDesktopNotifications(mode) ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={requesting}
              onClick={() =>
                void setMode(
                  hasNotificationSound(mode) ? "notifications-and-sound" : "notifications",
                )
              }
            >
              <T>Turn on notifications</T>
            </Button>
          ) : null}
          <Switch
            checked={settings.keepRunningInTray}
            onCheckedChange={(checked) => updateSettings({ keepRunningInTray: Boolean(checked) })}
            aria-label={gt`Keep running in tray`}
          />
        </>
      }
    />
  );
}
