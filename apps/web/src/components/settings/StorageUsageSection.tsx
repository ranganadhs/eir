import { useGT } from "gt-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Spinner } from "../ui/spinner";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const GiB = 1024 ** 3;
const size = (bytes: number) =>
  bytes >= GiB / 10 ? `${(bytes / GiB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

/** What Eir keeps on the selected machine. */
export function StorageUsageSection() {
  const gt = useGT();
  const environmentId = useSettingsScope().environment?.environmentId ?? null;
  const { data, error } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.storageUsage({ environmentId, input: {} }),
  );
  if (environmentId === null) return null;
  const names = {
    workspaces: gt`Workspaces`,
    history: gt`Conversations and history`,
    tools: gt`Downloaded tools and voice models`,
    attachments: gt`Pictures and attachments`,
  };
  const total = size(data?.items.reduce((sum, item) => sum + (item.bytes ?? 0), 0) ?? 0);
  return (
    <SettingsSection
      title={gt`On this machine`}
      description={data === null ? (error ?? undefined) : gt`${{ total }} in total.`}
    >
      {data === null ? (
        <SettingsRow
          title={error === null ? gt`Measuring…` : gt`Sizes are not available`}
          control={error === null ? <Spinner aria-hidden /> : null}
        />
      ) : (
        data.items.map((item) => (
          <SettingsRow
            key={item.kind}
            title={names[item.kind]}
            description={
              item.kind === "workspaces" && item.count !== null
                ? gt`Folders: ${{ count: item.count }}`
                : undefined
            }
            control={
              <span className="text-sm font-medium tabular-nums">
                {item.bytes === null ? gt`Unknown` : size(item.bytes)}
              </span>
            }
          />
        ))
      )}
    </SettingsSection>
  );
}
