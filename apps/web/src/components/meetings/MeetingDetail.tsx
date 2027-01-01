import { tasksByTurn } from "@t3tools/client-runtime/meetings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  Meeting,
  MeetingDestination,
  MeetingLink,
  MeetingTask,
} from "@t3tools/contracts/meetings";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  CalendarIcon,
  CheckIcon,
  FileTextIcon,
  MailIcon,
  MicIcon,
  VideoIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { isElectron } from "../../env";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDateTimeTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MeetingConnectors } from "./MeetingConnectors";
import { MeetingTaskCard, type MeetingTaskActions } from "./MeetingTaskCard";

type Tab = "summary" | "notes" | "transcript";

const LINK_ICONS = {
  call: VideoIcon,
  calendar: CalendarIcon,
  note: MicIcon,
  email: MailIcon,
  file: FileTextIcon,
} satisfies Record<MeetingLink["kind"], unknown>;

function LinkButton({ link }: { readonly link: MeetingLink }) {
  const gt = useGT();
  const Icon = LINK_ICONS[link.kind];
  const host = new URL(link.url).hostname;
  const label = {
    call: host.endsWith("zoom.us")
      ? gt`Zoom link`
      : host.startsWith("teams.")
        ? gt`Teams link`
        : gt`Google Meet link`,
    calendar: gt`Calendar event`,
    note: gt`Wispr Flow note`,
    email: gt`Notes email`,
    file: link.url.includes("/spreadsheets/")
      ? gt`Shared sheet`
      : link.url.includes("/presentation/")
        ? gt`Shared slides`
        : link.url.includes("/document/")
          ? gt`Shared document`
          : gt`Shared file`,
  }[link.kind];
  return (
    <Button
      size="sm"
      variant="ghost"
      title={link.url}
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      <Icon aria-hidden />
      {label}
      <ArrowUpRightIcon aria-hidden />
    </Button>
  );
}

/** A part of the meeting, naming the tasks it led to and linking to them. */
function Part({
  tasks,
  numberOf,
  selectedId,
  onSelect,
  children,
}: {
  readonly tasks: ReadonlyArray<MeetingTask>;
  readonly numberOf: (task: MeetingTask) => number;
  readonly selectedId: string | null;
  readonly onSelect: (task: MeetingTask) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const selected = tasks.some(({ id }) => id === selectedId);
  return (
    <li
      data-part={tasks.map(({ id }) => id).join(" ")}
      className={cn(
        "flex items-center gap-3 rounded-lg p-3 text-sm",
        selected ? "bg-primary/10" : tasks.length > 0 && "bg-card",
      )}
    >
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex shrink-0 flex-col gap-1">
        {tasks.map((task) => (
          <Badge
            key={task.id}
            size="lg"
            variant={
              task.id === selectedId
                ? "default"
                : task.status === "proposed" || task.status === "dismissed"
                  ? "secondary"
                  : "success"
            }
            render={<button type="button" onClick={() => onSelect(task)} />}
          >
            {task.status === "proposed" || task.status === "dismissed" ? null : (
              <CheckIcon aria-hidden />
            )}
            {gt`Task ${{ number: numberOf(task) }}`}
          </Badge>
        ))}
      </div>
    </li>
  );
}

function Transcript({
  environmentId,
  meeting,
  tasks,
  part,
}: {
  readonly environmentId: EnvironmentId;
  readonly meeting: Meeting;
  readonly tasks: ReadonlyArray<MeetingTask>;
  readonly part: Omit<Parameters<typeof Part>[0], "tasks" | "children">;
}) {
  const { data, error } = useEnvironmentQuery(
    serverEnvironment.meetingTranscript({ environmentId, input: { meetingId: meeting.id } }),
  );
  if (data === null) {
    return error === null ? (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden />
        <T>Getting the words from where they are kept…</T>
      </p>
    ) : (
      <p role="alert" className="text-sm text-destructive-foreground">
        {error}
      </p>
    );
  }
  const linked = tasksByTurn(data.turns, tasks);
  return data.turns.length === 0 ? (
    <p className="text-sm text-muted-foreground">
      <T>There is no transcript.</T>
    </p>
  ) : (
    <ol className="grid gap-1">
      {data.turns.map((turn, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- turns have no id and never move
        <Part key={index} {...part} tasks={linked.get(index) ?? []}>
          <p className="flex gap-2 text-xs text-muted-foreground">
            <span className="font-medium">{turn.speaker}</span>
            {turn.saidAt}
          </p>
          <p className="break-words whitespace-pre-wrap">{turn.text}</p>
        </Part>
      ))}
    </ol>
  );
}

function SayBar({
  settled,
  onSay,
}: {
  readonly settled: boolean;
  readonly onSay: (text: string) => string | null;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="sticky bottom-0 mt-auto grid gap-1 bg-background px-6 pt-2 pb-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() === "") return;
        const result = onSay(text.trim());
        setProblem(result);
        if (result === null) setText("");
      }}
    >
      {problem === null ? null : (
        <p role="alert" className="text-xs text-destructive-foreground">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Input
          aria-label={gt`Say what to do with the tasks`}
          placeholder={
            settled
              ? gt`Change your mind? Say “move the search task to my list”`
              : gt`Or say it: “1 to my list, 2 not needed”`
          }
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button
          size="icon"
          variant="secondary"
          type="submit"
          aria-label={gt`Do it`}
          disabled={text.trim() === ""}
        >
          <ArrowUpIcon />
        </Button>
      </div>
    </form>
  );
}

export function MeetingDetail({
  environmentId,
  meeting,
  tasks,
  projects,
  destinations,
  actions,
  selectedId,
  onSelect,
  onBack,
  onReadAgain,
  onUseSuggested,
  onSay,
  onOpenBoard,
}: {
  readonly environmentId: EnvironmentId;
  readonly meeting: Meeting;
  readonly tasks: ReadonlyArray<MeetingTask>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly destinations: ReadonlyArray<MeetingDestination>;
  readonly actions: MeetingTaskActions;
  readonly selectedId: string | null;
  readonly onSelect: (task: MeetingTask) => void;
  readonly onBack: () => void;
  readonly onReadAgain: () => void;
  readonly onUseSuggested: (tasks: ReadonlyArray<MeetingTask>) => void;
  /** Takes the tasks in the order they are numbered; returns what was not understood. */
  readonly onSay: (ordered: ReadonlyArray<MeetingTask>, text: string) => string | null;
  readonly onOpenBoard: () => void;
}) {
  const gt = useGT();
  const [tab, setTab] = useState<Tab>("summary");
  const [openedOn] = useState(() => new Date().toDateString());
  const [columns, setColumns] = useState<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the DOM to the card picked from a part
  useEffect(() => {
    columns
      ?.querySelector(`[data-card="${CSS.escape(selectedId ?? "")}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [columns, selectedId]);
  const timestampFormat = useEnvironmentSettings(
    environmentId,
    (settings) => settings.timestampFormat,
  );
  const mine = tasks.filter(({ owner }) => owner === null);
  const others = tasks.filter(({ owner }) => owner !== null);
  const ordered = [...mine, ...others];
  const numberOf = (task: MeetingTask) => ordered.findIndex(({ id }) => id === task.id) + 1;
  const undecided = mine.filter(({ status }) => status === "proposed");
  const development = undecided.filter((task) => task.development);
  const part = { numberOf, selectedId, onSelect };
  const about = (title: string) => tasks.filter((task) => task.topic === title);
  const card = (task: MeetingTask) => (
    <MeetingTaskCard
      key={task.id}
      task={task}
      number={numberOf(task)}
      selected={task.id === selectedId}
      projects={projects}
      destinations={destinations}
      actions={actions}
      onSelect={() => onSelect(task)}
    />
  );
  const start = formatShortTimestamp(meeting.startedAt, timestampFormat);
  const today = new Date(meeting.startedAt).toDateString() === openedOn;
  const day = today ? gt`Today, ${{ time: start }}` : null;
  const when = day ?? formatDateTimeTimestamp(meeting.startedAt, timestampFormat);
  const until =
    meeting.endedAt === null ? null : formatShortTimestamp(meeting.endedAt, timestampFormat);
  const people = new Intl.ListFormat(undefined, { type: "conjunction" }).format(meeting.people);
  const synced =
    meeting.readAt === null ? null : formatShortTimestamp(meeting.readAt, timestampFormat);
  const needYes = mine.filter(
    ({ status, sentTo }) => status === "started" && sentTo !== null,
  ).length;

  return (
    <div className="flex min-h-full flex-col">
      <WorkspacePageHeader
        electron={isElectron}
        className="sticky top-0 z-10 border-b bg-background"
      >
        <Button size="icon-sm" variant="ghost" aria-label={gt`All messages`} onClick={onBack}>
          <ArrowLeftIcon aria-hidden />
        </Button>
        <h1 className="truncate text-base font-semibold">
          {meeting.title || gt`Meeting without a title`}
        </h1>
        <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {[
            until === null ? when : gt`${{ when }} to ${{ until }}`,
            meeting.people.length === 0 ? "" : gt`with ${{ people }}`,
          ]
            .filter(Boolean)
            .join(", ")}
        </p>
        {synced === null ? null : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground max-md:hidden">
            {meeting.source === "email" ? (
              <MailIcon aria-hidden className="size-4" />
            ) : (
              <MicIcon aria-hidden className="size-4" />
            )}
            {meeting.source === "email"
              ? gt`Synced from Gmail at ${{ time: synced }}`
              : gt`Synced from Wispr Flow at ${{ time: synced }}`}
          </p>
        )}
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={meeting.status === "reading" || meeting.status === "waiting"}
          onClick={onReadAgain}
        >
          <T>Read it again</T>
        </Button>
      </WorkspacePageHeader>
      {meeting.links.length === 0 ? null : (
        <div className="flex flex-wrap gap-1 border-b px-4 py-2">
          {meeting.links.map((link) => (
            <LinkButton key={link.url} link={link} />
          ))}
        </div>
      )}
      {meeting.error === null ? null : (
        <p role="alert" className="px-4 pt-3 text-sm text-destructive-foreground">
          {meeting.error}
        </p>
      )}
      <div
        ref={setColumns}
        className="relative grid items-start gap-6 p-4 lg:grid-cols-[2fr_3fr] lg:gap-14"
      >
        <MeetingConnectors container={columns} />
        <section className="grid gap-3">
          <ToggleGroup
            size="sm"
            aria-label={gt`Meeting view`}
            value={[tab]}
            onValueChange={(next) => {
              const picked = next[0];
              if (picked === "summary" || picked === "notes" || picked === "transcript") {
                setTab(picked);
              }
            }}
          >
            <Toggle value="summary">{gt`Summary`}</Toggle>
            <Toggle value="notes">{gt`Notes`}</Toggle>
            <Toggle value="transcript">{gt`Transcript`}</Toggle>
          </ToggleGroup>
          {tab === "summary" ? (
            <>
              <p className="text-sm">{meeting.summary}</p>
              <ul className="grid gap-1">
                {meeting.notes.map((note) => (
                  <Part key={`${note.title}:${note.saidAt}`} {...part} tasks={about(note.title)}>
                    <p className="flex flex-wrap items-baseline gap-2">
                      <span className="font-semibold">{note.title}</span>
                      {note.saidAt === null ? null : (
                        <span className="text-xs text-muted-foreground">
                          {gt`Said at ${{ time: note.saidAt }}`}
                        </span>
                      )}
                    </p>
                    <p className="text-muted-foreground">{note.summary}</p>
                  </Part>
                ))}
              </ul>
              {meeting.decisions.length === 0 ? null : (
                <div className="grid gap-1 text-sm">
                  <h3 className="font-semibold">
                    <T>Decided</T>
                  </h3>
                  <ul className="grid gap-1">
                    {meeting.decisions.map((decision) => (
                      <li key={decision} className="flex gap-2">
                        <CheckIcon
                          aria-hidden
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        />
                        {decision}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : tab === "notes" ? (
            <>
              <ul className="grid gap-1">
                {meeting.notes.map((note) => (
                  <Part key={`${note.title}:${note.saidAt}`} {...part} tasks={about(note.title)}>
                    <p className="font-semibold">{note.title}</p>
                    <ul className="list-disc ps-5 text-muted-foreground">
                      {note.points.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                      {about(note.title).flatMap((task) =>
                        task.unclear.map((question) => (
                          <li key={`${task.id}:${question}`} className="text-warning-foreground">
                            {gt`Not clear: ${{ question }}`}
                          </li>
                        )),
                      )}
                    </ul>
                  </Part>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                <T>Eir’s own reading of what was said.</T>
              </p>
            </>
          ) : (
            <Transcript environmentId={environmentId} meeting={meeting} tasks={tasks} part={part} />
          )}
        </section>

        <section className="grid gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-lg font-semibold">
                {undecided.length > 1
                  ? gt`${{ count: undecided.length }} tasks for you`
                  : undecided.length === 1
                    ? gt`1 task for you`
                    : mine.length > 1
                      ? gt`${{ count: mine.length }} tasks have a place`
                      : mine.length === 1
                        ? gt`Your task has a place`
                        : gt`No tasks for you`}
              </h3>
              {undecided.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>Pick where each one goes. Nothing starts before that.</T>
                </p>
              ) : needYes > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {gt`Waiting for your yes before the next step: ${{ count: needYes }}`}
                </p>
              ) : null}
            </div>
            {undecided.length === 0 && mine.some(({ status }) => status === "listed") ? (
              <Button size="sm" variant="secondary" onClick={onOpenBoard}>
                <T>See on Board</T>
              </Button>
            ) : null}
            {development.length < 2 ? null : (
              <Button size="sm" variant="secondary" onClick={() => onUseSuggested(development)}>
                {destinations.length === 0 ? (
                  <T>Add all to development list</T>
                ) : (
                  <T>Use Eir’s choice for all</T>
                )}
              </Button>
            )}
          </div>
          {mine.map(card)}
          {others.length === 0 ? null : (
            <>
              <h4 className="mt-2 text-sm font-semibold">
                <T>Someone else is doing this</T>
              </h4>
              {others.map(card)}
            </>
          )}
        </section>
      </div>
      {ordered.length === 0 ? null : (
        <SayBar settled={undecided.length === 0} onSay={(text) => onSay(ordered, text)} />
      )}
    </div>
  );
}
