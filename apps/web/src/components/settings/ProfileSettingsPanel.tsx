import { itemsOfKind } from "@t3tools/client-runtime/learning";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { LearnedItem } from "@t3tools/contracts/learning";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { usePrimaryEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useCanChangeLearning, useLearning } from "../learning/useLearning";
import { Button } from "../ui/button";
import { useAccessClients } from "./AccessClientsSettings";
import { LanguageSettingRow, TimeFormatSettingRow } from "./LanguageSettingRows";
import { RenameEnvironmentDialog } from "./RenameEnvironmentDialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

function KnownItemRow({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: LearnedItem;
}) {
  const gt = useGT();
  const remove = useAtomCommand(serverEnvironment.deleteLearnedItem);
  const canChange = useCanChangeLearning(environmentId);
  return (
    <SettingsRow
      title={item.title}
      description={
        item.learnedAt === null
          ? null
          : gt`Learned on ${{ date: new Date(item.learnedAt).toLocaleDateString() }}`
      }
      control={
        <Button
          size="sm"
          variant="secondary"
          disabled={!canChange}
          onClick={() => void remove({ environmentId, input: { id: item.id } })}
        >
          {gt`Remove`}
        </Button>
      }
    />
  );
}

export function ProfileSettingsPanel() {
  const gt = useGT();
  const environment = usePrimaryEnvironment();
  const access = useAccessClients(null);
  const learning = useLearning();
  const [renaming, setRenaming] = useState(false);
  const name = environment?.label ?? gt`This machine`;
  const devices = access.rows.filter((row) => row.kind !== "link").length;
  const known =
    learning.snapshot === null ? [] : itemsOfKind(learning.snapshot, "behaviour").slice(0, 6);

  return (
    <SettingsPageContainer width="expanded">
      <div className="flex flex-wrap items-center gap-4">
        <span
          aria-hidden
          className="flex size-17 shrink-0 items-center justify-center rounded-full bg-secondary text-2xl font-semibold text-foreground"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold text-foreground">{name}</h2>
          <p className="text-note text-muted-foreground">
            {devices === 1 ? gt`1 device connected` : gt`${{ count: devices }} devices connected`}
          </p>
        </div>
        {environment === null ? null : (
          <Button variant="secondary" onClick={() => setRenaming(true)}>
            {gt`Edit name`}
          </Button>
        )}
      </div>

      <div className="grid items-start gap-7 lg:grid-cols-2">
        <div className="flex flex-col gap-6">
          <SettingsSection title={gt`How the Chief works with me`}>
            <LanguageSettingRow />
            <TimeFormatSettingRow />
          </SettingsSection>
          <SettingsSection title={gt`Account`}>
            <SettingsRow
              title={gt`Devices`}
              description={gt`Phones and browsers that can reach this machine`}
              control={
                <Button size="sm" variant="secondary" render={<Link to="/settings/access" />}>
                  {gt`Manage`}
                </Button>
              }
            />
          </SettingsSection>
        </div>
        <SettingsSection
          title={gt`What the Chief knows about me`}
          description={gt`It learns from your answers. Remove anything that’s wrong.`}
        >
          {learning.environmentId === null || known.length === 0 ? (
            <SettingsRow
              title={gt`Nothing yet`}
              description={gt`What you agree to keep from the daily review shows here.`}
            />
          ) : (
            known.map((item) => (
              <KnownItemRow key={item.id} environmentId={learning.environmentId!} item={item} />
            ))
          )}
          <SettingsRow
            title={gt`Everything learned`}
            control={
              <Button size="sm" variant="secondary" render={<Link to="/settings/learning" />}>
                {gt`Open`}
              </Button>
            }
          />
        </SettingsSection>
      </div>

      {environment === null ? null : (
        <RenameEnvironmentDialog
          open={renaming}
          onOpenChange={setRenaming}
          target={{
            environmentId: environment.environmentId,
            label: environment.label,
            serverConfig: environment.serverConfig,
          }}
        />
      )}
    </SettingsPageContainer>
  );
}
