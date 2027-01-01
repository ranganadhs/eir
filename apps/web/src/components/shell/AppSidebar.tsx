import { isLeadThreadId } from "@t3tools/contracts/lead";
import { useAtomValue } from "@effect/atom-react";
import { type JobTone, taskTone } from "@t3tools/client-runtime/jobs";
import type { Job } from "@t3tools/contracts/jobs";
import { useLocation, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  CalendarClockIcon,
  CheckIcon,
  CircleCheckIcon,
  Columns3Icon,
  CpuIcon,
  FolderGit2Icon,
  GaugeIcon,
  LayersIcon,
  type LucideIcon,
  MailIcon,
  MessageCircleIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { hasMcpFailuresAtom } from "../../state/presentation";
import { HistoryNavigationButton, SidebarBrand } from "../sidebar/SidebarChrome";
import { SidebarHostPressureWarning } from "../sidebar/SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "../sidebar/SidebarProviderUpdatePill";
import { SidebarThreadUndoNotice } from "../sidebar/SidebarThreadUndoNotice";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "../sidebar/SidebarUpdatePill";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { SidebarMenu, useSidebarMobile } from "../ui/sidebar";
import { AccountMenu } from "./AccountMenu";
import { type CurrentJobRow, useSidebarData } from "./shellData";
import { StopEverythingDialog, useStartAgain } from "./StopEverythingDialog";

const ROW_FOCUS = "outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset";

function useGoTo() {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (path: string) => {
    if (isMobile) setOpenMobile(false);
    router.history.push(path);
  };
}

/** The left column of every screen: navigation, current and settled jobs, profile, stop. */
export function AppSidebar() {
  const gt = useGT();
  const go = useGoTo();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [hiddenEntries] = useHiddenNavigationEntries();
  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);
  const data = useSidebarData();
  const startAgain = useStartAgain(data.environmentId);
  const [stopping, setStopping] = useState(false);

  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const schedulesActive = under("/schedules") || under("/settings/scheduled-tasks");
  const items: ReadonlyArray<{
    path: string;
    label: string;
    icon: LucideIcon;
    active: boolean;
    trailing?: React.ReactNode;
  }> = [
    {
      path: "/lead",
      label: gt({ context: "the agent that runs the other agents" })`Chief`,
      icon: MessageCircleIcon,
      // The Chief's page is its thread's.
      active: under("/lead") || isLeadThreadId(pathname.slice(pathname.lastIndexOf("/") + 1)),
      trailing:
        data.needYou > 0 ? (
          <span className="font-semibold text-warning-foreground">
            {data.needYou === 1 ? gt`1 needs you` : gt`${{ count: data.needYou }} need you`}
          </span>
        ) : null,
    },
    { path: "/board", label: gt`Board`, icon: Columns3Icon, active: under("/board") },
    {
      path: "/jobs",
      label: gt`Jobs`,
      icon: LayersIcon,
      active: under("/jobs"),
      trailing: data.currentJobs.length || null,
    },
    {
      path: "/settled",
      label: gt`Settled`,
      icon: CircleCheckIcon,
      active: under("/settled"),
      trailing: data.settledCount || null,
    },
    { path: "/messages", label: gt`Messages`, icon: MailIcon, active: under("/messages") },
    { path: "/memory", label: gt`Memory`, icon: CpuIcon, active: under("/memory") },
    ...(hiddenEntries.includes("usage")
      ? []
      : [{ path: "/usage", label: gt`Usage`, icon: GaugeIcon, active: under("/usage") }]),
    {
      path: "/workspaces",
      label: gt`Workspaces`,
      icon: FolderGit2Icon,
      active: under("/workspaces"),
    },
    {
      path: "/schedules",
      label: gt`Schedules`,
      icon: CalendarClockIcon,
      active: schedulesActive,
    },
    {
      path: "/settings",
      label: gt`Settings`,
      icon: SettingsIcon,
      active: under("/settings") && !schedulesActive,
      trailing: hasMcpFailures ? (
        <span aria-label={gt`Needs attention`} className="block size-2 rounded-full bg-warning" />
      ) : null,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarTop />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        <nav aria-label={gt`Pages`}>
          {items.map((item) => (
            <button
              key={item.path}
              type="button"
              aria-current={item.active ? "page" : undefined}
              onClick={() => go(item.path)}
              className={cn(
                "flex h-8.5 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-sidebar-row-hover",
                ROW_FOCUS,
                item.active
                  ? "bg-sidebar-row-active font-semibold text-foreground"
                  : "text-sidebar-foreground/80",
              )}
            >
              <item.icon
                aria-hidden
                className={cn("size-4 shrink-0", item.active && "text-warning")}
              />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 pr-0.5 text-xs text-muted-foreground tabular-nums">
                {item.trailing}
              </span>
            </button>
          ))}
        </nav>
        <CurrentJobs rows={data.currentJobs} onOpen={(job) => go(`/jobs?job=${job.id}`)} />
        {data.recentSettled.length > 0 ? (
          <SettledJobs
            jobs={data.recentSettled}
            onOpen={(job) => go(`/settled?job=${job.id}`)}
            onSeeAll={() => go("/settled")}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-2 px-3 pb-3.5">
        <div className="flex flex-col gap-2 empty:hidden">
          <SidebarProviderUpdatePill />
          <SidebarUpdateArchitectureWarning />
        </div>
        <SidebarMenu className="flex-row items-center empty:hidden">
          <SidebarThreadUndoNotice />
          <SidebarHostPressureWarning />
          <SidebarUpdatePill />
        </SidebarMenu>
        <AccountMenu />
        <button
          type="button"
          disabled={data.environmentId === null}
          onClick={() => (data.held ? void startAgain() : setStopping(true))}
          className={cn(
            "h-8.5 w-full rounded-lg border text-sm font-semibold disabled:opacity-50",
            ROW_FOCUS,
            data.held
              ? "border-success/70 text-success-foreground hover:bg-success/10"
              : "border-destructive/70 text-destructive-foreground hover:bg-destructive/10",
          )}
        >
          {data.held ? <T>Start again</T> : <T>Stop everything</T>}
        </button>
      </div>
      {data.environmentId === null ? null : (
        <StopEverythingDialog
          environmentId={data.environmentId}
          open={stopping}
          onOpenChange={setStopping}
        />
      )}
    </div>
  );
}

/** The window's drag strip, then the brand and search. */
function SidebarTop() {
  const gt = useGT();
  const stageLabel = useEnvironmentStageLabel();
  const mode = useEnvironmentIdentificationMode();
  const backdrop = resolveSidebarStageBackdropVariant(stageLabel, mode);
  const pill = mode === "pill" ? resolveEnvironmentIdentificationPillLabel(stageLabel) : null;
  return (
    <div className="relative shrink-0">
      {backdrop ? <SidebarStageBackdrop variant={backdrop} /> : null}
      <div
        className={cn(
          "relative z-10 flex h-11 items-center justify-end pr-3",
          isElectron && "drag-region",
        )}
      >
        {isElectron ? (
          <div className="hidden items-center md:flex">
            <HistoryNavigationButton direction="back" onBackdrop={backdrop !== null} />
            <HistoryNavigationButton direction="forward" onBackdrop={backdrop !== null} />
          </div>
        ) : null}
      </div>
      <div className="relative z-10 flex h-9 items-center gap-2 pr-3 pl-5">
        <SidebarBrand onBackdrop={backdrop !== null} />
        {pill ? (
          <Badge data-environment-identification="pill" size="sm" variant="secondary">
            {pill}
          </Badge>
        ) : null}
        <button
          type="button"
          aria-label={gt`Search`}
          onClick={() => openCommandPalette()}
          className={cn(
            "ml-auto flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
            ROW_FOCUS,
          )}
        >
          <SearchIcon aria-hidden className="size-4" />
        </button>
      </div>
      <div className="h-3.5" />
    </div>
  );
}

const TONE_DOT: Readonly<Record<JobTone, string>> = {
  "needs-you": "bg-warning",
  failed: "bg-destructive",
  running: "bg-success",
  checking: "bg-info",
  waiting: "bg-muted-foreground",
  done: "bg-success",
};

function useJobStatus() {
  const gt = useGT();
  return ({ lead }: CurrentJobRow) => {
    if (!lead) return { tone: "waiting" as const, text: gt`No tasks yet` };
    const tone = taskTone(lead);
    if (tone === "failed") return { tone, text: gt`${{ task: lead.title }} failed` };
    if (tone === "needs-you") {
      if (lead.state === "waiting_for_approval") return { tone, text: gt`Waiting for your yes` };
      return { tone, text: gt`Waiting for your answer` };
    }
    if (tone === "checking") return { tone, text: gt`Checking ${{ task: lead.title }}` };
    if (tone === "running") return { tone, text: lead.title };
    if (lead.state === "paused") return { tone, text: gt`Paused` };
    return { tone, text: gt`Waiting in line` };
  };
}

function SectionLabel({ children }: { readonly children: React.ReactNode }) {
  return <h2 className="text-xs font-semibold text-muted-foreground">{children}</h2>;
}

function CurrentJobs({
  rows,
  onOpen,
}: {
  readonly rows: ReadonlyArray<CurrentJobRow>;
  readonly onOpen: (job: Job) => void;
}) {
  const status = useJobStatus();
  return (
    <section className="mt-6">
      <div className="px-2 pb-1.5">
        <SectionLabel>
          <T>Current jobs</T>
        </SectionLabel>
      </div>
      {rows.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          <T>Nothing is running.</T>
        </p>
      ) : null}
      {rows.map((row) => {
        const { tone, text } = status(row);
        return (
          <button
            key={row.job.id}
            type="button"
            onClick={() => onOpen(row.job)}
            className={cn(
              "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-sidebar-row-hover",
              ROW_FOCUS,
            )}
          >
            <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", TONE_DOT[tone])} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-4 font-medium">{row.job.title}</span>
              <span
                className={cn(
                  "mt-0.5 block truncate text-xs",
                  tone === "needs-you" ? "text-warning-foreground" : "text-muted-foreground",
                )}
              >
                {text}
              </span>
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** Time of day for today, the weekday within a week, else the date. */
function settledWhen(iso: string) {
  const date = new Date(iso);
  const age = Date.now() - date.getTime();
  if (date.toDateString() === new Date().toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return age < 7 * 24 * 60 * 60 * 1000
    ? date.toLocaleDateString(undefined, { weekday: "short" })
    : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function SettledJobs({
  jobs,
  onOpen,
  onSeeAll,
}: {
  readonly jobs: ReadonlyArray<Job>;
  readonly onOpen: (job: Job) => void;
  readonly onSeeAll: () => void;
}) {
  return (
    <section className="mt-4">
      <div className="flex items-center justify-between px-2 pb-1">
        <SectionLabel>
          <T>Settled</T>
        </SectionLabel>
        <button
          type="button"
          onClick={onSeeAll}
          className={cn("rounded text-xs font-semibold text-muted-foreground", ROW_FOCUS)}
        >
          <T>See all</T>
        </button>
      </div>
      {jobs.map((job) => (
        <button
          key={job.id}
          type="button"
          onClick={() => onOpen(job)}
          className={cn(
            "flex h-7.5 w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-sidebar-row-hover",
            ROW_FOCUS,
          )}
        >
          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
          <span className="min-w-0 flex-1 truncate text-sidebar-foreground/80">{job.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {job.settledAt === null ? null : settledWhen(job.settledAt)}
          </span>
        </button>
      ))}
    </section>
  );
}
