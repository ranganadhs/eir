import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  developmentList,
  meetingSkillPrompt,
  meetingTaskPrompt,
  parseMeetingCommand,
  reminderTime,
} from "@t3tools/client-runtime/meetings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  MeetingDestination,
  MeetingTask,
  MeetingTaskStatus,
  MeetingsSnapshot,
} from "@t3tools/contracts/meetings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, CalendarCheckIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { newMessageId, newThreadId } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { MeetingDetail } from "./MeetingDetail";
import { EditMeetingTaskDialog, MeetingTaskCard, type MeetingTaskActions } from "./MeetingTaskCard";
import { SendTaskDialog } from "./SendTaskDialog";
import { useMeetingJobs } from "./useMeetingJobs";

function Nothing({ title, description }: { readonly title: string; readonly description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CalendarCheckIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** One meeting, or the development list, whichever the address names. */
export function MeetingsContent({
  environmentId,
  snapshot,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: MeetingsSnapshot;
}) {
  const gt = useGT();
  // The address names the open meeting, so a link to it works whether or not the page is open.
  const meetingId = useLocation({ select: (location) => location.hash });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<MeetingTask | null>(null);
  const [sending, setSending] = useState<{
    readonly task: MeetingTask;
    readonly destination: MeetingDestination;
  } | null>(null);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const modelSelection = useEnvironmentSettings(
    environmentId,
    (settings) => settings.defaultModelSelection ?? settings.textGenerationModelSelection,
  );
  const setStatus = useAtomCommand(serverEnvironment.setMeetingTaskStatus);
  const editTask = useAtomCommand(serverEnvironment.editMeetingTask);
  const readAgain = useAtomCommand(serverEnvironment.readMeetingAgain);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const handleNewThread = useNewThreadHandler();
  const { openScratchProject } = useScratchProject();
  const navigate = useNavigate();
  const jobs = useMeetingJobs(environmentId);
  const reminders = useEnvironmentQuery(
    serverEnvironment.messagesLive({ environmentId, input: {} }),
  ).data?.reminders;
  const setReminder = useAtomCommand(serverEnvironment.setReminder);
  const removeReminder = useAtomCommand(serverEnvironment.removeReminder);
  const list = developmentList(snapshot);
  const meeting = snapshot.meetings.find(({ id }) => id === meetingId);
  const showMeeting = (id: string) => void navigate({ to: "/messages", hash: id });
  const tasksOf = (id: string) => snapshot.tasks.filter((task) => task.meetingId === id);
  const meetingOf = (task: MeetingTask) =>
    snapshot.meetings.find(({ id }) => id === task.meetingId);
  const openMeeting = (id: string, taskId?: string) => {
    setSelectedId(taskId ?? null);
    showMeeting(id);
  };

  const move = (tasks: ReadonlyArray<MeetingTask>, status: MeetingTaskStatus) =>
    setStatus({ environmentId, input: { taskIds: tasks.map(({ id }) => id), status } });
  const projectFor = async (task: MeetingTask) =>
    projects.find(({ id }) => id === task.projectId) ?? (await openScratchProject(environmentId));

  const write = async (task: MeetingTask) => {
    const project = await projectFor(task);
    if (!project) return;
    const prompt = meetingTaskPrompt(task, meetingOf(task));
    const opened = await handleNewThread(scopeProjectRef(environmentId, project.id), { prompt });
    if (opened === null) return;
    // A draft that already held text keeps it, so this task is not in it.
    const draft = useComposerDraftStore.getState().getComposerDraft(opened.draftId);
    if (draft?.prompt !== prompt) {
      toastManager.add({
        type: "error",
        title: gt`This project has a message you have not sent`,
        description: gt`Send or clear it, then start the task again.`,
      });
      return;
    }
    await move([task], "started");
  };

  const send = async (task: MeetingTask, destination: MeetingDestination, text: string) => {
    setSending(null);
    const project = await projectFor(task);
    if (!project) return;
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    // The text quotes other people, so the thread asks before it acts.
    const runtimeMode = "approval-required";
    const started = await startTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        modelSelection,
        titleSeed: task.title,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title: task.title,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (started._tag === "Failure") return;
    await setStatus({
      environmentId,
      input: {
        taskIds: [task.id],
        status: "started",
        sent: { skill: destination.skill, threadId },
      },
    });
  };

  /** On the list means in line: the queue starts it when there is memory for it. */
  const toList = async (tasks: ReadonlyArray<MeetingTask>) => {
    await move(tasks, "listed");
    await jobs.queue(
      tasks.filter((task) => task.owner === null),
      (task) => meetingTaskPrompt(task, meetingOf(task)),
    );
  };
  const takeOut = async (task: MeetingTask, status: MeetingTaskStatus) => {
    await jobs.cancel(task);
    await move([task], status);
  };
  const reminderFor = (task: MeetingTask) =>
    reminders?.find(({ target }) => target.type === "meeting-task" && target.id === task.id);

  const reminderFailed = (result: { readonly _tag: "Success" | "Failure" }) => {
    if (result._tag !== "Failure") return;
    toastManager.add({ type: "error", title: gt`Could not change the reminder` });
  };

  const actions: MeetingTaskActions = {
    toList: (task) => void toList([task]),
    queued: jobs.of,
    openBoard: () => void navigate({ to: "/board" }),
    reminderAt: (task) => reminderFor(task)?.at ?? null,
    remind: (task) =>
      void setReminder({
        environmentId,
        input: {
          target: { type: "meeting-task", id: task.id },
          title: task.title,
          at: reminderTime(task.due, new Date()).toISOString(),
        },
      }).then(reminderFailed),
    forget: (task) => {
      const reminder = reminderFor(task);
      if (reminder) {
        void removeReminder({ environmentId, input: { reminderId: reminder.id } }).then(
          reminderFailed,
        );
      }
    },
    toSkill: (task, destination) => setSending({ task, destination }),
    write: (task) => void write(task),
    dismiss: (task) => void takeOut(task, "dismissed"),
    undecide: (task) => void takeOut(task, "proposed"),
    done: (task) => void takeOut(task, "done"),
    edit: setEditing,
    answer: (task, question, answer) =>
      void editTask({
        environmentId,
        input: {
          taskId: task.id,
          title: task.title,
          what: task.what,
          due: task.due,
          projectId: task.projectId,
          answer: { question, answer },
        },
      }),
    openList: () => showMeeting("list"),
    openThread: (task) => {
      if (task.threadId === null) return;
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, task.threadId)),
      });
    },
  };
  /** Skill choices still each need their own yes, so only the first of them is asked for. */
  const applySuggested = (tasks: ReadonlyArray<MeetingTask>) => {
    const skillFor = (task: MeetingTask) =>
      snapshot.destinations.find(({ skill }) => skill === task.suggestedSkill);
    const forList = tasks.filter((task) => skillFor(task) === undefined);
    if (forList.length > 0) void toList(forList);
    const task = tasks.find((candidate) => skillFor(candidate) !== undefined);
    const destination = task === undefined ? undefined : skillFor(task);
    if (task && destination) setSending({ task, destination });
  };

  const dialogs = (
    <>
      {editing === null ? null : (
        <EditMeetingTaskDialog
          task={editing}
          projects={projects}
          onClose={() => setEditing(null)}
          onSave={(input) => void editTask({ environmentId, input })}
        />
      )}
      {sending === null ? null : (
        <SendTaskDialog
          destination={sending.destination}
          initialText={meetingSkillPrompt(
            sending.task,
            meetingOf(sending.task),
            sending.destination.skill,
          )}
          project={projects.find(({ id }) => id === sending.task.projectId)?.title ?? null}
          from={meetingOf(sending.task)?.title || null}
          saidBy={sending.task.askedBy}
          onClose={() => setSending(null)}
          onUseList={() => {
            void toList([sending.task]);
            setSending(null);
          }}
          onSend={(text) => void send(sending.task, sending.destination, text)}
        />
      )}
    </>
  );

  /** Runs a typed line the same way the buttons would. Skills still ask for their own yes. */
  const say = (ordered: ReadonlyArray<MeetingTask>, text: string): string | null => {
    const { steps, unknown } = parseMeetingCommand(text, {
      tasks: ordered.map((task, index) => ({ number: index + 1, title: task.title })),
      destinations: snapshot.destinations,
    });
    if (unknown.length > 0 || steps.length === 0) {
      return gt`I did not understand “${{ text: unknown.join(", ") || text }}”. Try “1 to my list, 2 not needed”.`;
    }
    const picked = (kind: (typeof steps)[number]["kind"]) =>
      steps.flatMap((step) => (step.kind === kind ? [ordered[step.number - 1]!] : []));
    const listedNow = picked("list");
    if (listedNow.length > 0) void toList(listedNow);
    for (const task of picked("dismiss")) void takeOut(task, "dismissed");
    for (const task of picked("done")) void takeOut(task, "done");
    for (const task of picked("remind")) actions.remind(task);
    const skillStep = steps.find((step) => step.kind === "skill");
    const destination = snapshot.destinations.find(
      ({ skill }) => skillStep?.kind === "skill" && skill === skillStep.skill,
    );
    if (skillStep && destination) {
      setSending({ task: ordered[skillStep.number - 1]!, destination });
    } else {
      const writing = picked("write")[0];
      if (writing) void write(writing);
    }
    return null;
  };

  if (meeting !== undefined) {
    return (
      <>
        <MeetingDetail
          key={meeting.id}
          environmentId={environmentId}
          meeting={meeting}
          tasks={tasksOf(meeting.id)}
          projects={projects}
          destinations={snapshot.destinations}
          actions={actions}
          selectedId={
            tasksOf(meeting.id).some(({ id }) => id === selectedId)
              ? selectedId
              : (tasksOf(meeting.id).find(
                  ({ status, owner }) => status === "proposed" && owner === null,
                )?.id ?? null)
          }
          onSelect={(task) => setSelectedId(task.id)}
          onBack={() => showMeeting("")}
          onReadAgain={() => void readAgain({ environmentId, input: { meetingId: meeting.id } })}
          onUseSuggested={applySuggested}
          onSay={say}
          onOpenBoard={actions.openBoard}
        />
        {dialogs}
      </>
    );
  }

  return (
    <div className="flex min-h-full flex-col">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`All messages`}
          onClick={() => showMeeting("")}
        >
          <ArrowLeftIcon aria-hidden />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
          <T>Development list</T>
        </h1>
      </WorkspacePageHeader>
      {list.length === 0 ? (
        <Nothing
          title={gt`Your development list is empty`}
          description={gt`Tasks you add wait here until they start.`}
        />
      ) : (
        <div className="mx-auto grid w-full max-w-3xl gap-3 px-4 py-6">
          {list.map((task, index) => (
            <MeetingTaskCard
              key={task.id}
              task={task}
              number={index + 1}
              selected={task.id === selectedId}
              projects={projects}
              destinations={snapshot.destinations}
              actions={actions}
              onSelect={() => setSelectedId(task.id)}
              source={{
                title: meetingOf(task)?.title || gt`Meeting without a title`,
                open: () => openMeeting(task.meetingId, task.id),
              }}
            />
          ))}
        </div>
      )}
      {dialogs}
    </div>
  );
}
