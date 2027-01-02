import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  isChatMessage,
  type MailMessage,
  type MessagesSnapshot,
} from "@t3tools/contracts/messages";
import type { Meeting, MeetingsSnapshot } from "@t3tools/contracts/meetings";
import { developmentList } from "@t3tools/client-runtime/meetings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  CalendarIcon,
  ChevronRightIcon,
  ListTodoIcon,
  MailIcon,
  MessageSquareIcon,
  MicIcon,
  RefreshCwIcon,
} from "lucide-react";
import { type ReactNode } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { MeetingsContent } from "../meetings/MeetingsPage";
import { GoogleExpiredNotice } from "../google/GoogleExpiredNotice";
import { MeetingSourceRow } from "../meetings/MeetingSources";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MailDetail } from "./MailDetail";

const NO_MAIL: MessagesSnapshot = {
  connected: false,
  checking: false,
  checkedAt: null,
  error: null,
  messages: [],
  reminders: [],
  readToday: 0,
};

/** Today shows the time; earlier days show the day. */
function shortWhen(iso: string, format: TimestampFormat) {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? formatShortTimestamp(iso, format)
    : new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(date);
}

function Row({
  icon,
  title,
  line,
  when,
  selected,
  attention,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly line: ReactNode;
  readonly when?: string | undefined;
  readonly selected: boolean;
  readonly attention?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={selected}
        onClick={onClick}
        className={cn(
          "flex w-full cursor-pointer gap-3 rounded-lg px-2.5 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected ? "bg-accent" : "hover:bg-accent/50",
        )}
      >
        <span aria-hidden className={cn("pt-0.5 *:size-4", attention && "text-warning")}>
          {icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex justify-between gap-3">
            <span className="truncate text-sm font-semibold">{title}</span>
            {when === undefined ? null : (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{when}</span>
            )}
          </span>
          <span className="block truncate text-sm text-muted-foreground">{line}</span>
        </span>
      </button>
    </li>
  );
}

function Group({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <section>
      <h2 className="px-2.5 pt-3 pb-1.5 text-xs font-semibold text-muted-foreground">{label}</h2>
      <ul className="grid grid-cols-1 gap-0.5">{children}</ul>
    </section>
  );
}

/** A group that opens and closes from its heading, and stays as the user left it. */
function FoldingGroup({
  id,
  label,
  count,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useLocalStorage(`eir:messages:${id}`, true, Schema.Boolean);
  return (
    <section>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 pt-3 pb-1.5 text-xs font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 transition-transform", open && "rotate-90")}
          />
          {label}
          <span className="ms-auto font-normal tabular-nums">{count}</span>
        </button>
      </h2>
      {open ? <ul className="grid grid-cols-1 gap-0.5">{children}</ul> : null}
    </section>
  );
}

function MeetingLine({
  meeting,
  toDecide,
}: {
  readonly meeting: Meeting;
  readonly toDecide: number;
}) {
  if (meeting.status === "failed") return <T>Could not read it</T>;
  if (meeting.status === "reading") return <T>Reading it now</T>;
  if (meeting.status === "waiting") return <T>Waiting to be read</T>;
  if (toDecide > 0) return <ToDecide count={toDecide} />;
  return meeting.summary;
}

function ToDecide({ count }: { readonly count: number }) {
  const gt = useGT();
  return gt`Tasks to decide: ${{ count }}`;
}

function Inbox({
  environmentId,
  mail,
  meetings,
}: {
  readonly environmentId: EnvironmentId;
  readonly mail: MessagesSnapshot;
  readonly meetings: MeetingsSnapshot;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const hash = useLocation({ select: (location) => location.hash });
  const format = useEnvironmentSettings(environmentId, (settings) => settings.timestampFormat);
  const open = (next: string) => void navigate({ to: "/messages", hash: next });

  const toDecide = (id: string) =>
    meetings.tasks.filter((task) => task.meetingId === id && task.status === "proposed").length;
  const listed = developmentList(meetings);
  const reply = mail.messages.filter((item) => item.bucket === "reply" && item.state === "open");
  const read = mail.messages.filter((item) => item.bucket === "read" && item.state === "open");
  const rest = mail.messages.filter((item) => !reply.includes(item) && !read.includes(item));
  const first = reply[0] ?? read[0] ?? rest[0];
  const selected =
    mail.messages.find((item) => `mail:${item.id}` === hash) ??
    (hash === "" || meetings.upcoming.some(({ id }) => id === hash) ? first : undefined);

  const mailRow = (item: MailMessage) => (
    <Row
      key={item.id}
      icon={isChatMessage(item) ? <MessageSquareIcon /> : <MailIcon />}
      title={item.from}
      line={item.line || item.subject}
      when={shortWhen(item.receivedAt, format)}
      selected={selected?.id === item.id}
      attention={item.bucket === "reply" && item.state === "open"}
      onClick={() => open(`mail:${item.id}`)}
    />
  );
  const empty = mail.messages.length === 0 && meetings.meetings.length === 0;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,430px)_minmax(0,1fr)]">
      <div className="min-h-0 overflow-y-auto border-e px-3 pb-4">
        <div className="pt-3 empty:hidden">
          <GoogleExpiredNotice environmentId={environmentId} />
        </div>
        {mail.error === null ? null : (
          <p role="alert" className="px-2.5 pt-3 text-sm text-destructive-foreground">
            {mail.error}
          </p>
        )}
        {reply.length === 0 ? null : <Group label={gt`Needs a reply`}>{reply.map(mailRow)}</Group>}
        {read.length === 0 ? null : <Group label={gt`Worth reading`}>{read.map(mailRow)}</Group>}
        {meetings.upcoming.length === 0 ? null : (
          <Group label={gt`Coming up`}>
            {meetings.upcoming.slice(0, 3).map((event) => (
              <Row
                key={event.id}
                icon={<CalendarIcon />}
                title={event.title || gt`Meeting without a title`}
                line={
                  event.openTasks.filter(({ done }) => !done)[0]?.title ?? event.people.join(", ")
                }
                when={shortWhen(event.startsAt, format)}
                selected={hash === event.id}
                onClick={() => open(event.id)}
              />
            ))}
          </Group>
        )}
        {meetings.meetings.length === 0 && listed.length === 0 ? null : (
          <FoldingGroup id="meetings" label={gt`Meetings`} count={meetings.meetings.length}>
            {listed.length === 0 ? null : (
              <Row
                icon={<ListTodoIcon />}
                title={gt`Development list`}
                line={gt`Tasks on it: ${{ count: listed.length }}`}
                selected={false}
                onClick={() => open("list")}
              />
            )}
            {meetings.meetings.map((meeting) => (
              <Row
                key={meeting.id}
                icon={meeting.source === "email" ? <MailIcon /> : <MicIcon />}
                title={meeting.title || gt`Meeting without a title`}
                line={<MeetingLine meeting={meeting} toDecide={toDecide(meeting.id)} />}
                when={shortWhen(meeting.startedAt, format)}
                selected={false}
                attention={toDecide(meeting.id) > 0}
                onClick={() => open(meeting.id)}
              />
            ))}
          </FoldingGroup>
        )}
        {rest.length === 0 ? null : (
          <FoldingGroup id="nothing" label={gt`Nothing to do`} count={rest.length}>
            {rest.map(mailRow)}
          </FoldingGroup>
        )}
        {empty ? (
          <p className="px-2.5 pt-4 text-sm text-muted-foreground">
            {mail.connected ? (
              <T>No new email yet. Eir checks every 5 minutes.</T>
            ) : (
              <T>Connect Google or Wispr Flow to see messages and meetings here.</T>
            )}
          </p>
        ) : null}
      </div>
      <div className="min-h-0 overflow-y-auto scrollbar-gutter-both bg-card">
        {selected !== undefined ? (
          <MailDetail
            key={selected.id}
            environmentId={environmentId}
            mail={selected}
            reminder={mail.reminders.find(
              ({ target }) => target.type === "mail" && target.id === selected.id,
            )}
          />
        ) : (
          <div className="mx-auto grid max-w-lg gap-4 px-6 py-10">
            <div>
              <h2 className="text-lg font-semibold">
                {mail.connected ? <T>Nothing to read</T> : <T>Connect your messages</T>}
              </h2>
              <p className="text-sm text-muted-foreground">
                <T>
                  Google gives email and chat summaries, suggested replies and meeting notes. Wispr
                  Flow gives recorded meetings. Nothing is sent without your yes.
                </T>
              </p>
            </div>
            <div className="overflow-hidden rounded-xl border bg-background">
              {meetings.sources.map((state) => (
                <MeetingSourceRow key={state.source} environmentId={environmentId} state={state} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Loading() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Reading your messages`}
      className="grid w-full max-w-md gap-4 px-6 py-6"
    >
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} className="h-11" />
      ))}
    </div>
  );
}

export function MessagesPage() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const mail = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.messagesLive({ environmentId, input: {} }),
  );
  const meetings = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.meetingsLive({ environmentId, input: {} }),
  );
  const checkMail = useAtomCommand(serverEnvironment.checkMessagesNow);
  const checkMeetings = useAtomCommand(serverEnvironment.checkMeetingsNow);
  const hash = useLocation({ select: (location) => location.hash });
  // A meeting and the development list take the whole page and bring their own header.
  const meetingView =
    hash === "list" || (meetings.data?.meetings.some(({ id }) => id === hash) ?? false);
  const connected = meetings.data?.sources.some((source) => source.connected) ?? false;
  const checking =
    (mail.data?.checking ?? false) ||
    (meetings.data?.sources.some((source) => source.checking) ?? false);
  // Meetings stay usable when only the email feed fails.
  const inbox = mail.data ?? (mail.error === null ? null : { ...NO_MAIL, error: mail.error });

  return (
    <SidebarInset
      {...workspaceAreaProps("meetings", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {meetingView ? null : (
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="text-base font-semibold">
            <T>Messages</T>
          </h1>
          <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {mail.data?.connected ? gt`Emails read today: ${{ count: mail.data.readToday }}` : null}
          </p>
          {environmentId !== null && (connected || mail.data?.connected) ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={checking}
              onClick={() => {
                void checkMail({ environmentId, input: {} });
                void checkMeetings({ environmentId, input: {} });
              }}
            >
              <RefreshCwIcon aria-hidden />
              <T>Check now</T>
            </Button>
          ) : null}
        </WorkspacePageHeader>
      )}
      {environmentId !== null && inbox !== null && meetings.data !== null ? (
        meetingView ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MeetingsContent environmentId={environmentId} snapshot={meetings.data} />
          </div>
        ) : (
          <Inbox environmentId={environmentId} mail={inbox} meetings={meetings.data} />
        )
      ) : meetings.error === null ? (
        <Loading />
      ) : (
        <p role="alert" className="px-6 py-6 text-sm text-destructive-foreground">
          {meetings.error}
        </p>
      )}
    </SidebarInset>
  );
}
