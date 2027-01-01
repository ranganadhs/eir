import { useAtomValue } from "@effect/atom-react";
import { environmentAccessLists } from "@t3tools/client-runtime/environment-access";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BellIcon,
  BellOffIcon,
  BrainIcon,
  CalendarCheckIcon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  GiftIcon,
  SettingsIcon,
  SmartphoneIcon,
  UserIcon,
} from "lucide-react";
import { useState } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { isElectron } from "../../env";
import { isMacPlatform } from "../../lib/utils";
import { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { authEnvironment } from "../../state/auth";
import {
  useEnvironmentIdentities,
  useIssuesSupported,
  usePrimaryEnvironmentId,
  usePullRequestsSupported,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { primaryServerProvidersAtom, primaryServerSettingsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useWrappedUnopened } from "../../state/wrappedNotice";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { useSidebarMobile } from "../ui/sidebar";
import { useQuietUntil } from "./preferences";

const QUIET_MS = 60 * 60 * 1000;

/** The paired devices of this machine's server, when this client may see them. */
function useDevices() {
  const environmentId = usePrimaryEnvironmentId();
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const changes = useEnvironmentQuery(
    canRead && environmentId !== null
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  ).data;
  if (changes?.type !== "snapshot") return null;
  const others = environmentAccessLists(changes.payload).clientSessions.filter(
    (session) => !session.current,
  );
  const phones = others.flatMap(({ client: device, connected }) =>
    device.deviceType === "mobile" ? [{ name: device.label ?? device.os, connected }] : [],
  );
  // The connected one, when there are several.
  return { count: others.length, phone: phones.find((phone) => phone.connected) ?? phones[0] };
}

/** The profile row at the foot of the sidebar, and the menu it opens. */
export function AccountMenu() {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const environmentId = usePrimaryEnvironmentId();
  const computer = useEnvironmentIdentities().find(
    (environment) => environment.environmentId === environmentId,
  )?.label;
  const [quietUntil, setQuietUntil] = useQuietUntil();
  const devices = useDevices();
  // The desktop app's menu owns this shortcut; a browser has no such menu.
  const settingsShortcut = isElectron && isMacPlatform(navigator.platform) ? "⌘," : null;
  const [hiddenEntries] = useHiddenNavigationEntries();
  const pullRequests = usePullRequestsSupported() && !hiddenEntries.includes("pullRequests");
  const issues = useIssuesSupported() && !hiddenEntries.includes("issues");
  const wrappedUnopened = useWrappedUnopened();
  const [now, setNow] = useState(() => Date.now());

  const name = computer ?? "Eir";
  const initial = [...name][0]?.toLocaleUpperCase();
  const quiet = quietUntil > now;
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const go = (path: string) => {
    close();
    router.history.push(path);
  };
  const avatar = (size: string) => (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-sidebar-row-active font-semibold text-foreground ${size}`}
    >
      {initial}
    </span>
  );

  return (
    <Menu onOpenChange={(open) => open && setNow(Date.now())}>
      <MenuTrigger
        render={
          <button
            type="button"
            aria-label={gt`Account: ${{ name }}`}
            className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm font-semibold outline-hidden ring-ring hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset"
          />
        }
      >
        {avatar("size-6.5 text-xs")}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {quiet ? <BellOffIcon className="size-3.5 text-muted-foreground" /> : null}
        {devices?.phone ? (
          <SmartphoneIcon
            aria-label={devices.phone.connected ? gt`Phone connected` : gt`Phone offline`}
            className={
              devices.phone.connected
                ? "size-4 text-success-foreground"
                : "size-4 text-muted-foreground"
            }
          />
        ) : null}
        <span className="relative">
          <ChevronsUpDownIcon className="size-3.5 text-muted-foreground" />
          {wrappedUnopened ? (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </span>
      </MenuTrigger>
      <MenuPopup side="top" align="start" className="w-75">
        <div className="flex items-center gap-3 px-2 py-2">
          {avatar("size-8.5 text-sm")}
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{name}</p>
            <p className="truncate text-sm text-muted-foreground">
              {devices === null || devices.count === 0
                ? gt`This machine`
                : devices.count === 1
                  ? gt`This machine and 1 device`
                  : gt`This machine and ${{ count: devices.count }} devices`}
            </p>
          </div>
        </div>
        <MenuSeparator />
        <AgentItems onOpen={go} />
        {devices?.phone ? (
          <MenuItem onClick={() => go("/settings/connections")}>
            <SmartphoneIcon
              className={devices.phone.connected ? "text-success-foreground" : undefined}
            />
            <MenuItemLabel>{devices.phone.name ?? gt`Phone`}</MenuItemLabel>
            <MenuItemDetail>{devices.phone.connected ? gt`Connected` : gt`Offline`}</MenuItemDetail>
          </MenuItem>
        ) : null}
        <MenuSeparator />
        {pullRequests ? (
          <MenuItem
            onClick={() => {
              close();
              void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
            }}
          >
            <PullRequestGlyph.pullRequest />
            <T>Pull requests</T>
          </MenuItem>
        ) : null}
        {issues ? (
          <MenuItem
            onClick={() => {
              close();
              void navigate({ to: "/issues", search: readIssueListPreferences() });
            }}
          >
            <IssueGlyph.issue />
            <T context="sidebar link to the list of issues">Issues</T>
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => go("/meetings")}>
          <CalendarCheckIcon />
          <T>Meetings</T>
        </MenuItem>
        <MenuItem onClick={() => go("/learning")}>
          <BrainIcon />
          <T>Daily review</T>
        </MenuItem>
        <MenuItem onClick={() => go("/wrapped")}>
          <GiftIcon />
          <MenuItemLabel>
            <T>Wrapped 2026</T>
          </MenuItemLabel>
          {wrappedUnopened ? (
            <MenuItemDetail>
              <T>New</T>
            </MenuItemDetail>
          ) : null}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => go("/settings/profile")}>
          <UserIcon />
          <T>Profile</T>
        </MenuItem>
        <MenuItem onClick={() => go("/settings")}>
          <SettingsIcon />
          <MenuItemLabel>
            <T>Settings</T>
          </MenuItemLabel>
          {settingsShortcut ? <MenuItemDetail>{settingsShortcut}</MenuItemDetail> : null}
        </MenuItem>
        <MenuItem onClick={() => setQuietUntil(quiet ? 0 : Date.now() + QUIET_MS)}>
          {quiet ? <BellIcon /> : <BellOffIcon />}
          {quiet ? <T>Turn notifications back on</T> : <T>Quiet for 1 hour</T>}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function AgentItems({ onOpen }: { readonly onOpen: (path: string) => void }) {
  const gt = useGT();
  const providers = useAtomValue(primaryServerProvidersAtom);
  const settings = useAtomValue(primaryServerSettingsAtom);
  const detail = (provider: ServerProvider) => {
    const state = welcomeAgentState(provider, settings);
    if (state === "signIn") return gt`Sign in`;
    if (state === "attention") return gt`Needs a look`;
    if (state !== "ready") return null;
    const windows = provider.usageLimits?.windows ?? [];
    const session = windows.find((window) => window.kind === "session");
    if (session) return gt`${{ percent: Math.round(session.usedPercent) }}% of session`;
    const weekly = windows.find((window) => window.kind === "weekly");
    if (weekly) return gt`${{ percent: Math.round(weekly.usedPercent) }}% of week`;
    return gt({ context: "agent status" })`Ready`;
  };
  return providers.flatMap((provider) => {
    const status = provider.installed ? detail(provider) : null;
    if (status === null) return [];
    const agent = resolveProviderInstanceDisplayName(provider);
    const ready = welcomeAgentState(provider, settings) === "ready";
    return (
      <MenuItem key={provider.instanceId} onClick={() => onOpen("/settings/providers")}>
        {ready ? (
          <CircleCheckIcon className="text-success-foreground" />
        ) : (
          <CircleAlertIcon className="text-warning-foreground" />
        )}
        <MenuItemLabel>
          <span className="inline-flex items-center gap-1.5">
            <ProviderInstanceIcon
              driverKind={provider.driver}
              displayName={agent}
              iconClassName="size-3.5"
            />
            {agent}
          </span>
        </MenuItemLabel>
        <MenuItemDetail>{status}</MenuItemDetail>
      </MenuItem>
    );
  });
}
