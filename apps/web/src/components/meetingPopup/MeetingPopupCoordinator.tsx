import {
  advanceMeetingReminders,
  emptyMeetingReminders,
  foundMeetingTasks,
  meetingJoinUrl,
  runMeetingReminderClock,
  type FoundTasks,
  type MeetingReminderInput,
  type MeetingReminders,
} from "@t3tools/client-runtime/meeting-reminders";
import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import { ensureLocalApi } from "../../localApi";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { MeetingNotice } from "./MeetingNotice";
import { MeetingPopupDialog } from "./MeetingPopupDialog";

const MEMORY_KEY = "t3code:meeting-reminders";
const Memory = Schema.Struct({
  shown: Schema.Array(Schema.String),
  noticed: Schema.Array(Schema.String),
});

// Read on every tick, so one tab's pop-up is not repeated by the next.
function readMemory() {
  try {
    return getLocalStorageItem(MEMORY_KEY, Memory) ?? emptyMeetingReminders.memory;
  } catch {
    return emptyMeetingReminders.memory;
  }
}

function useOpenMeeting() {
  const navigate = useNavigate();
  return (meetingId: string) => void navigate({ to: "/meetings", hash: meetingId });
}

function systemNotification(title: string, body: string, tag: string, onClick: () => void) {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const notification = new Notification(title, { body, tag });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      onClick();
    });
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
  }
}

/** The desktop app's main process keeps time and draws its own windows; this only feeds it. */
function DesktopMeetingReminders({
  bridge,
  input,
}: {
  readonly bridge: NonNullable<DesktopBridge["meetingReminders"]>;
  readonly input: MeetingReminderInput | null;
}) {
  const openMeeting = useOpenMeeting();
  const takeOpenRequest = useEffectEvent(() => {
    void bridge.takeOpenRequest().then((meetingId) => {
      if (meetingId !== null) openMeeting(meetingId);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the desktop main process
  useEffect(() => {
    // A window opened by "See tasks" missed the event, so it asks once on mount too.
    takeOpenRequest();
    return bridge.onOpenRequest(() => takeOpenRequest());
  }, [bridge]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands server data to the desktop main process
  useEffect(() => {
    // Not while loading: an empty list would replace what the main process already knows.
    if (input !== null) void bridge.update(input);
  }, [bridge, input]);
  return null;
}

function BrowserMeetingReminders({ input }: { readonly input: MeetingReminderInput | null }) {
  const gt = useGT();
  const openMeeting = useOpenMeeting();
  const reminders = useRef<MeetingReminders>(emptyMeetingReminders);
  const [view, setView] = useState<{ reminders: MeetingReminders; nowMs: number }>({
    reminders: emptyMeetingReminders,
    nowMs: 0,
  });

  const announceTasks = (notice: FoundTasks) => {
    systemNotification(
      notice.title || gt`Meeting without a title`,
      gt`Summary, notes and transcript are ready. Pick where each task goes.`,
      `meeting-tasks:${notice.meetingId}`,
      () => openMeeting(notice.meetingId),
    );
  };

  const tick = useEffectEvent((nowMs: number) => {
    const current = { ...reminders.current, memory: readMemory() };
    const next = advanceMeetingReminders(current, input ?? { upcoming: [], found: [] }, nowMs);
    if (next !== current) setLocalStorageItem(MEMORY_KEY, next.memory, Memory);
    if (next.popup !== null && next.popup.id !== current.popup?.id) {
      systemNotification(
        next.popup.title || gt`Meeting without a title`,
        gt`Your meeting is about to start.`,
        `meeting:${next.popup.id}`,
        () => {},
      );
    }
    if (next.notice !== null && next.notice !== current.notice) announceTasks(next.notice);
    reminders.current = next;
    setView({ reminders: reminders.current, nowMs });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a wall-clock timer while mounted
  useEffect(() => {
    const fiber = Effect.runFork(
      runMeetingReminderClock((nowMs) => Effect.sync(() => tick(nowMs))),
    );
    return () => void Effect.runFork(Fiber.interrupt(fiber));
  }, []);

  const { popup, notice } = view.reminders;
  const dismiss = (part: "popup" | "notice") => {
    reminders.current = { ...reminders.current, [part]: null };
    setView((previous) => ({ ...previous, reminders: reminders.current }));
  };
  return (
    <>
      {notice === null ? null : (
        <MeetingNotice
          notice={notice}
          onLater={() => dismiss("notice")}
          onSeeTasks={() => {
            dismiss("notice");
            openMeeting(notice.meetingId);
          }}
        />
      )}
      {popup === null ? null : (
        <MeetingPopupDialog
          meeting={popup}
          nowMs={view.nowMs}
          onClose={() => dismiss("popup")}
          onJoin={() => {
            const url = meetingJoinUrl(popup.joinUrl);
            if (url !== null) void ensureLocalApi().shell.openExternal(url);
            dismiss("popup");
          }}
        />
      )}
    </>
  );
}

export function MeetingPopupCoordinator() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const environmentId = primaryEnvironmentId ?? connectedIds[0] ?? null;
  const { data } = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.meetingsLive({ environmentId, input: {} }),
  );
  const input = data === null ? null : { upcoming: data.upcoming, found: foundMeetingTasks(data) };
  const bridge = window.desktopBridge?.meetingReminders;
  return bridge ? (
    <DesktopMeetingReminders bridge={bridge} input={input} />
  ) : (
    <BrowserMeetingReminders input={input} />
  );
}
