import { isYesNoQuestion, reminderTime } from "@t3tools/client-runtime/meetings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { JobTask } from "@t3tools/contracts/jobs";
import type {
  MeetingDestination,
  MeetingTask,
  MeetingsEditTaskInput,
} from "@t3tools/contracts/meetings";
import { T, useGT } from "gt-react";
import { CheckIcon, CircleHelpIcon, ListTodoIcon, TerminalIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { cn } from "~/lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

export interface MeetingTaskActions {
  readonly toList: (task: MeetingTask) => void;
  readonly toSkill: (task: MeetingTask, destination: MeetingDestination) => void;
  /** Work that isn't development: opens a thread with the task, unsent. */
  readonly write: (task: MeetingTask) => void;
  readonly dismiss: (task: MeetingTask) => void;
  readonly undecide: (task: MeetingTask) => void;
  readonly done: (task: MeetingTask) => void;
  readonly edit: (task: MeetingTask) => void;
  readonly answer: (task: MeetingTask, question: string, answer: string) => void;
  readonly openList: () => void;
  readonly openThread: (task: MeetingTask) => void;
  /** Its task in the queue, when it has one. */
  readonly queued: (task: MeetingTask) => JobTask | undefined;
  readonly openBoard: () => void;
  readonly reminderAt: (task: MeetingTask) => string | null;
  readonly remind: (task: MeetingTask) => void;
  readonly forget: (task: MeetingTask) => void;
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words">{children}</dd>
    </div>
  );
}

/** A question that must be settled before the work starts, and what was said to it. */
function Question({
  question,
  answer,
  editable,
  onAnswer,
}: {
  readonly question: string;
  readonly answer: string | undefined;
  readonly editable: boolean;
  readonly onAnswer: (answer: string) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const yes = gt`Yes`;
  const no = gt`No`;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-background px-3 py-2 text-sm">
      <CircleHelpIcon aria-hidden className="size-4 shrink-0 text-warning" />
      <p className="min-w-40 flex-1">{question}</p>
      {answer !== undefined ? (
        <>
          <span className="font-semibold">{answer}</span>
          {editable ? (
            <Button size="xs" variant="ghost-muted" onClick={() => onAnswer("")}>
              <T>Change</T>
            </Button>
          ) : null}
        </>
      ) : !editable ? null : isYesNoQuestion(question) ? (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => onAnswer("Yes")}>
            {yes}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onAnswer("No")}>
            {no}
          </Button>
        </div>
      ) : (
        <form
          className="flex w-full gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() !== "") onAnswer(text.trim());
          }}
        >
          <Input
            size="sm"
            aria-label={question}
            placeholder={gt`Your answer`}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <Button size="sm" variant="secondary" type="submit" disabled={text.trim() === ""}>
            <T>Save</T>
          </Button>
        </form>
      )}
    </div>
  );
}

function Destination({
  icon,
  title,
  description,
  suggested,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly suggested: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Button
      size="multiline"
      variant={suggested ? "default" : "secondary"}
      className="min-w-48 flex-1 justify-start text-start"
      onClick={onClick}
    >
      {icon}
      <span className="ms-1 grid min-w-0">
        <span className="font-semibold">{title}</span>
        <span className="text-xs font-normal opacity-80">{description}</span>
      </span>
    </Button>
  );
}

function StateLine({
  tone,
  children,
  action,
}: {
  readonly tone: "done" | "needs-you";
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-md px-3 py-1.5 text-sm",
        tone === "done"
          ? "bg-success/8 text-success-foreground"
          : "bg-warning/8 text-warning-foreground",
      )}
    >
      <span aria-hidden className="size-2 rounded-full bg-current" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

const GiB = 1024 ** 3;

function QueueState({
  job,
  onOpenBoard,
}: {
  readonly job: JobTask | undefined;
  readonly onOpenBoard: () => void;
}) {
  const gt = useGT();
  const size = job === undefined ? "" : (job.weightBytes / GiB).toFixed(1);
  return (
    <button type="button" className="cursor-pointer text-start" onClick={onOpenBoard}>
      {job === undefined
        ? gt`On your development list.`
        : job.state === "running" || job.state === "allocated"
          ? gt`On your development list. It is running.`
          : job.state === "waiting_for_approval"
            ? gt`On your development list. It waits for your yes.`
            : job.state === "done"
              ? gt`On your development list. Its agent finished.`
              : job.state === "failed"
                ? gt`On your development list. It failed. ${{ reason: job.reason ?? "" }}`
                : job.wait?.type === "memory"
                  ? gt`On your development list. Starts when ${{ size }} GB is free`
                  : gt`On your development list. In line.`}
    </button>
  );
}

export function MeetingTaskCard({
  task,
  number,
  selected,
  projects,
  destinations,
  actions,
  onSelect,
  source,
}: {
  readonly task: MeetingTask;
  readonly number: number;
  readonly selected: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly destinations: ReadonlyArray<MeetingDestination>;
  readonly actions: MeetingTaskActions;
  readonly onSelect: () => void;
  /** The meeting it came from, on lists that span meetings. Opens it. */
  readonly source?: { readonly title: string; readonly open: () => void } | undefined;
}) {
  const gt = useGT();
  const project = projects.find(({ id }) => id === task.projectId);
  const undecided = task.status === "proposed";
  const mine = task.owner === null;
  const suggested = destinations.find(({ skill }) => skill === task.suggestedSkill);
  const sentTo = destinations.find(({ skill }) => skill === task.sentTo)?.name ?? task.sentTo;
  const asks = mine && task.development && destinations.length > 0;
  // An unpicked proposal is one row: what it is, and the places it can go.
  const compact = undecided && !selected;
  const reminderAt = actions.reminderAt(task);
  const minute = useNowMinute();
  const day = (date: Date) =>
    new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" }).format(
      date,
    );
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(
    reminderTime(task.due, new Date(`${minute}Z`)),
  );
  const job = actions.queued(task);
  const choices = !mine ? (
    <>
      {reminderAt === null ? (
        <Button size="sm" variant="secondary" onClick={() => actions.remind(task)}>
          {gt`Remind me ${{ day: weekday }}`}
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => actions.forget(task)}>
          <T>Undo reminder</T>
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => actions.toList(task)}>
        <T>Add to my list to follow up</T>
      </Button>
    </>
  ) : asks ? (
    <>
      <Button
        size="sm"
        variant={suggested === undefined ? "default" : "secondary"}
        onClick={() => actions.toList(task)}
      >
        <T>Development list</T>
      </Button>
      {destinations.map((destination) => (
        <Button
          key={destination.skill}
          size="sm"
          variant={suggested?.skill === destination.skill ? "default" : "secondary"}
          onClick={() => actions.toSkill(task, destination)}
        >
          {destination.name}
        </Button>
      ))}
    </>
  ) : task.development ? (
    <Button size="sm" onClick={() => actions.toList(task)}>
      <T>Development list</T>
    </Button>
  ) : (
    <Button size="sm" onClick={() => actions.write(task)}>
      <T>Write it</T>
    </Button>
  );
  return (
    <article
      data-card={task.id}
      data-state={undecided ? (selected ? "selected" : "open") : task.status}
      className={cn(
        "grid gap-3 rounded-xl border bg-card p-4",
        selected && undecided && "border-primary",
        task.status === "dismissed" && "opacity-64",
      )}
    >
      <div className={cn("flex flex-wrap gap-3", compact ? "items-center" : "items-start")}>
        <span
          aria-hidden
          className={cn(
            "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
            !mine || task.status === "dismissed"
              ? "bg-secondary"
              : undecided
                ? selected
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary"
                : "bg-success/16 text-success-foreground",
          )}
        >
          {mine && !undecided && task.status !== "dismissed" ? (
            <CheckIcon className="size-3.5" />
          ) : (
            number
          )}
        </span>
        <div className="grid min-w-48 flex-1 gap-1">
          <h3 className={cn("font-semibold", selected ? "text-base" : "text-sm")}>
            <button
              type="button"
              className="cursor-pointer text-start"
              aria-expanded={selected}
              onClick={onSelect}
            >
              {task.title}
            </button>
          </h3>
          {selected ? (
            <p className="text-sm text-muted-foreground">{task.what}</p>
          ) : (
            <p className="truncate text-sm text-muted-foreground">
              {reminderAt !== null
                ? gt`Eir reminds you on ${{ date: day(new Date(reminderAt)) }}`
                : task.due === null
                  ? task.what
                  : gt`By ${{ date: task.due }}`}
            </p>
          )}
          {source === undefined ? null : (
            <div>
              <Button size="xs" variant="ghost-muted" onClick={source.open}>
                {gt`From ${{ meeting: source.title }}`}
              </Button>
            </div>
          )}
        </div>
        {compact ? <div className="flex flex-wrap gap-2">{choices}</div> : null}
      </div>

      {selected ? (
        <div className="grid gap-3 ps-9">
          <dl className="grid grid-cols-3 gap-3">
            <Fact label={gt`Asked by`}>{task.askedBy ?? gt`Not said`}</Fact>
            <Fact label={gt`Due`}>{task.due ?? gt`Not said`}</Fact>
            <Fact label={gt`Project`}>{project?.title ?? gt`Not set`}</Fact>
          </dl>
          {task.unclear.map((question) => (
            <Question
              key={question}
              question={question}
              answer={task.answers.find((entry) => entry.question === question)?.answer}
              editable={undecided}
              onAnswer={(answer) => actions.answer(task, question, answer)}
            />
          ))}
          {task.why === "" && task.advice === "" ? null : (
            <p className="text-xs text-muted-foreground">
              {[task.why, task.advice].filter(Boolean).join(" ")}
            </p>
          )}
          {task.related.length === 0 ? null : (
            <p className="text-xs text-muted-foreground">
              {gt`Related: ${{ titles: task.related.map(({ title }) => title).join(", ") }}`}
            </p>
          )}
        </div>
      ) : null}

      {compact ? null : (
        <div className="grid gap-2 ps-9">
          {undecided && asks ? (
            <>
              <p className="text-sm font-medium">
                <T>Where should this go?</T>
              </p>
              <div className="flex flex-wrap gap-2">
                <Destination
                  icon={<ListTodoIcon aria-hidden />}
                  title={gt`Development list`}
                  description={
                    suggested === undefined ? gt`I suggest this` : gt`Start it from your own list`
                  }
                  suggested={suggested === undefined}
                  onClick={() => actions.toList(task)}
                />
                {destinations.map((destination) => (
                  <Destination
                    key={destination.skill}
                    icon={<TerminalIcon aria-hidden />}
                    title={destination.name}
                    description={destination.description}
                    suggested={suggested?.skill === destination.skill}
                    onClick={() => actions.toSkill(task, destination)}
                  />
                ))}
              </div>
            </>
          ) : null}
          {undecided ? (
            <div className="flex flex-wrap gap-2">
              {asks ? null : choices}
              <Button size="sm" variant="ghost" onClick={() => actions.edit(task)}>
                <T>Edit</T>
              </Button>
              <Button size="sm" variant="ghost-muted" onClick={() => actions.dismiss(task)}>
                <T>Not needed</T>
              </Button>
            </div>
          ) : null}
          {task.status === "listed" ? (
            <StateLine
              tone={job?.state === "failed" ? "needs-you" : "done"}
              action={
                <>
                  <Button size="xs" variant="ghost" onClick={() => actions.write(task)}>
                    <T context="begin work on a task">Start</T>
                  </Button>
                  {source === undefined ? (
                    <Button size="xs" variant="ghost" onClick={actions.openList}>
                      <T>Open list</T>
                    </Button>
                  ) : (
                    <Button size="xs" variant="ghost" onClick={() => actions.undecide(task)}>
                      <T>Take out</T>
                    </Button>
                  )}
                </>
              }
            >
              <QueueState job={job} onOpenBoard={actions.openBoard} />
            </StateLine>
          ) : null}
          {task.status === "started" ? (
            <StateLine
              tone={task.sentTo === null ? "done" : "needs-you"}
              action={
                <>
                  {task.threadId === null ? null : (
                    <Button size="xs" variant="ghost" onClick={() => actions.openThread(task)}>
                      <T>Read and answer</T>
                    </Button>
                  )}
                  <Button size="xs" variant="ghost" onClick={() => actions.done(task)}>
                    <T>Mark as done</T>
                  </Button>
                </>
              }
            >
              {sentTo === null ? <T>Started.</T> : gt`${{ name: sentTo }} asks for your yes`}
            </StateLine>
          ) : null}
          {task.status === "done" || task.status === "dismissed" ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              {task.status === "done" ? <T>Done</T> : <T>Not needed</T>}
              <Button size="xs" variant="ghost" onClick={() => actions.undecide(task)}>
                <T>Bring back</T>
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </article>
  );
}

export function EditMeetingTaskDialog({
  task,
  projects,
  onClose,
  onSave,
}: {
  readonly task: MeetingTask;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly onClose: () => void;
  readonly onSave: (input: MeetingsEditTaskInput) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const [title, setTitle] = useState<string>(task.title);
  const [what, setWhat] = useState(task.what);
  const [due, setDue] = useState(task.due ?? "");
  const [projectId, setProjectId] = useState<string>(task.projectId ?? "");
  const chosen = projects.find(({ id }) => id === projectId);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Edit task</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              onSave({
                taskId: task.id,
                title: title.trim(),
                what: what.trim(),
                due: due.trim() === "" ? null : due.trim(),
                projectId: chosen?.id ?? null,
              });
              onClose();
            }}
          >
            <label className="grid gap-1.5">
              <T>Title</T>
              <Input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="grid gap-1.5">
              <T>What</T>
              <Textarea rows={8} value={what} onChange={(event) => setWhat(event.target.value)} />
            </label>
            <label className="grid gap-1.5">
              <T>Due</T>
              <Input value={due} onChange={(event) => setDue(event.target.value)} />
            </label>
            <div className="grid gap-1.5">
              <T>Project</T>
              <Select value={projectId} onValueChange={(value) => setProjectId(value ?? "")}>
                <SelectTrigger aria-label={gt`Project`}>
                  <SelectValue>{chosen?.title ?? gt`No project`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="">{gt`No project`}</SelectItem>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={title.trim() === ""}>
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
