import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function SkipListDialog({
  value,
  onSave,
  onClose,
}: {
  readonly value: ReadonlyArray<string>;
  readonly onSave: (value: ReadonlyArray<string>) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(value.join("\n"));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Skip these senders</T>
          </DialogTitle>
          <DialogDescription>
            <T>One name, address or domain on each line. Their emails are not read.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Textarea
            aria-label={gt`Senders to skip`}
            rows={8}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            onClick={() => {
              onSave([
                ...new Set(
                  text
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                ),
              ]);
              onClose();
            }}
          >
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function MessagesSettingsPanel() {
  const gt = useGT();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const environmentId = useSettingsScope().environment?.environmentId ?? null;
  const { data } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.meetingsLive({ environmentId, input: {} }),
  );
  const gmail = data?.sources.some((source) => source.source === "email" && source.connected);
  const [editingSkip, setEditingSkip] = useState(false);
  const styles = {
    short: gt`Short and friendly`,
    formal: gt`Polite and formal`,
    detailed: gt`Detailed`,
  };
  const keep = {
    "0": gt`No limit`,
    "30": gt`30 days`,
    "90": gt`90 days`,
    "365": gt`1 year`,
  };
  const skipCount = settings.messagesSkip.length;

  return (
    <SettingsPageContainer>
      <SettingsSection title={gt`Reading`}>
        <SettingsRow
          serverScoped
          settingKeys={["messagesRead"]}
          title={gt`Read new emails`}
          description={gt`Eir checks every 5 minutes`}
          control={
            <ScopedSwitch
              settingKeys={["messagesRead"]}
              aria-label={gt`Read new emails`}
              checked={settings.messagesRead}
              onCheckedChange={(checked) => update({ messagesRead: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["messagesShowNewsletters"]}
          title={gt`Show newsletters`}
          control={
            <ScopedSwitch
              settingKeys={["messagesShowNewsletters"]}
              aria-label={gt`Show newsletters`}
              checked={settings.messagesShowNewsletters}
              onCheckedChange={(checked) => update({ messagesShowNewsletters: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          title={gt`Accounts to read`}
          control={
            <span className="text-sm font-medium">
              {gmail ? <T>Gmail</T> : <T>None connected</T>}
            </span>
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["messagesSkip"]}
          title={gt`Skip these senders`}
          description={gt`On the list: ${{ count: skipCount }}`}
          control={
            <Button size="sm" variant="secondary" onClick={() => setEditingSkip(true)}>
              <T>Edit list</T>
            </Button>
          }
        />
      </SettingsSection>
      <SettingsSection title={gt`Replies`}>
        <SettingsRow
          serverScoped
          settingKeys={["messagesWriteReplies"]}
          title={gt`Write replies for me`}
          description={gt`A reply is only sent after your yes`}
          control={
            <ScopedSwitch
              settingKeys={["messagesWriteReplies"]}
              aria-label={gt`Write replies for me`}
              checked={settings.messagesWriteReplies}
              onCheckedChange={(checked) => update({ messagesWriteReplies: Boolean(checked) })}
            />
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["messagesReplyStyle"]}
          title={gt`My writing style`}
          control={
            <Select
              value={settings.messagesReplyStyle}
              onValueChange={(value) => {
                if (value === "short" || value === "formal" || value === "detailed") {
                  update({ messagesReplyStyle: value });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`My writing style`}>
                <SelectValue>{styles[settings.messagesReplyStyle]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(["short", "formal", "detailed"] as const).map((style) => (
                  <SelectItem key={style} value={style}>
                    {styles[style]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["messagesSignature"]}
          title={gt`Add my signature`}
          description={gt`The one set in Gmail`}
          control={
            <ScopedSwitch
              settingKeys={["messagesSignature"]}
              aria-label={gt`Add my signature`}
              checked={settings.messagesSignature}
              onCheckedChange={(checked) => update({ messagesSignature: Boolean(checked) })}
            />
          }
        />
      </SettingsSection>
      <SettingsSection title={gt`Safety`}>
        <SettingsRow
          title={
            <span className="flex items-center gap-3">
              <ShieldCheckIcon aria-hidden className="size-4 text-muted-foreground" />
              <T>Instructions inside messages</T>
            </span>
          }
          description={gt`Always ignored. This can’t be turned off.`}
          control={
            <span className="text-sm font-medium">
              <T>Ignored</T>
            </span>
          }
        />
        <SettingsRow
          serverScoped
          settingKeys={["messagesKeepDays"]}
          title={gt`Keep summaries for`}
          control={
            <Select
              value={String(settings.messagesKeepDays ?? 0)}
              onValueChange={(value) => {
                update({
                  messagesKeepDays:
                    value === "30"
                      ? 30
                      : value === "90"
                        ? 90
                        : value === "365"
                          ? 365
                          : DEFAULT_UNIFIED_SETTINGS.messagesKeepDays,
                });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Keep summaries for`}>
                <SelectValue>
                  {keep[String(settings.messagesKeepDays ?? 0) as keyof typeof keep]}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {(Object.keys(keep) as Array<keyof typeof keep>)
                  .sort((a, b) => Number(a) - Number(b))
                  .map((days) => (
                    <SelectItem key={days} value={days}>
                      {keep[days]}
                    </SelectItem>
                  ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>
      {editingSkip ? (
        <SkipListDialog
          value={settings.messagesSkip}
          onSave={(messagesSkip) => update({ messagesSkip: [...messagesSkip] })}
          onClose={() => setEditingSkip(false)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
