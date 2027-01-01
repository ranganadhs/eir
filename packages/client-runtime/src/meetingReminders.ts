import type { MeetingsSnapshot, UpcomingMeeting } from "@t3tools/contracts/meetings";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

export const MEETING_REMINDER_LEAD_MS = 5 * 60_000;
const TICK = Duration.seconds(5);
/** Older finds are backlog, such as the first read of a week of meetings, not news. */
const FOUND_READ_WITHIN_MS = 60 * 60_000;
const FOUND_MEETING_WITHIN_MS = 24 * 60 * 60_000;
const MEMORY_LIMIT = 200;
const RING_SCALE_MS = 3 * MEETING_REMINDER_LEAD_MS;

export interface FoundTasks {
  readonly meetingId: string;
  readonly title: string;
  readonly count: number;
  readonly startedAt: string;
  readonly readAt: string | null;
}

export interface MeetingReminderInput {
  readonly upcoming: ReadonlyArray<UpcomingMeeting>;
  readonly found: ReadonlyArray<FoundTasks>;
}

/** What was already shown. Each app keeps it on disk, so a restart shows nothing twice. */
export interface MeetingReminderMemory {
  readonly shown: ReadonlyArray<string>;
  readonly noticed: ReadonlyArray<string>;
}

export interface MeetingReminders {
  readonly popup: UpcomingMeeting | null;
  readonly notice: FoundTasks | null;
  readonly memory: MeetingReminderMemory;
}

export const emptyMeetingReminders: MeetingReminders = {
  popup: null,
  notice: null,
  memory: { shown: [], noticed: [] },
};

/** A meeting moved to a new time gets a new key, so it is announced again. */
export const meetingReminderKey = (meeting: UpcomingMeeting) =>
  `${meeting.id}@${Date.parse(meeting.startsAt)}`;

/** The link Join may open: https only. It comes from a calendar anyone can write to. */
export function meetingJoinUrl(joinUrl: string | null): string | null {
  if (joinUrl === null || !URL.canParse(joinUrl)) return null;
  const url = new URL(joinUrl);
  return url.protocol === "https:" ? url.href : null;
}

// Product names, which are not translated.
const CALL_SERVICES: ReadonlyArray<readonly [domain: string, product: string]> = [
  ["meet.google.com", "Google Meet"],
  ["zoom.us", "Zoom"],
  ["teams.microsoft.com", "Microsoft Teams"],
  ["teams.live.com", "Microsoft Teams"],
];

export function meetingCallService(joinUrl: string | null): string | null {
  const url = meetingJoinUrl(joinUrl);
  if (url === null) return null;
  const { hostname } = new URL(url);
  const service = CALL_SERVICES.find(
    ([domain]) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
  return service?.[1] ?? null;
}

/** The people a pop-up names, and how many more there are: "1 other" would be no shorter. */
export function meetingPeople(people: ReadonlyArray<string>) {
  const shown = people.length > 4 ? people.slice(0, 3) : people;
  return { shown, others: people.length - shown.length };
}

/** Minutes to the start, or once it has started, minutes left of the meeting. */
export function meetingCountdown(meeting: UpcomingMeeting, nowMs: number) {
  const start = Date.parse(meeting.startsAt);
  const end = Date.parse(meeting.endsAt);
  if (nowMs >= end) return { phase: "over" as const, minutes: 0, fraction: 0 };
  const before = nowMs < start;
  const left = (before ? start : end) - nowMs;
  const whole = before ? RING_SCALE_MS : Math.max(end - start, 1);
  const minutes = Math.ceil(left / 60_000);
  return {
    phase: before ? ("before" as const) : ("running" as const),
    minutes,
    // By whole minutes, so the pop-up is redrawn once a minute and not on every tick.
    fraction: Math.min(1, (minutes * 60_000) / whole),
  };
}

/** Meetings with tasks still waiting for a decision. */
export function foundMeetingTasks(snapshot: MeetingsSnapshot): ReadonlyArray<FoundTasks> {
  return snapshot.meetings.flatMap((meeting) => {
    const count = snapshot.tasks.filter(
      (task) => task.meetingId === meeting.id && task.status === "proposed",
    ).length;
    return count === 0
      ? []
      : [
          {
            meetingId: meeting.id,
            title: meeting.title,
            count,
            startedAt: meeting.startedAt,
            readAt: meeting.readAt,
          },
        ];
  });
}

function duePopup(
  upcoming: ReadonlyArray<UpcomingMeeting>,
  shown: ReadonlyArray<string>,
  nowMs: number,
): UpcomingMeeting | null {
  const due = upcoming
    .filter(
      (meeting) =>
        meetingJoinUrl(meeting.joinUrl) !== null &&
        nowMs >= Date.parse(meeting.startsAt) - MEETING_REMINDER_LEAD_MS &&
        nowMs < Date.parse(meeting.endsAt) &&
        !shown.includes(meetingReminderKey(meeting)),
    )
    // Hermes has no toSorted; the filter already made a copy.
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  // After sleep several can be going: the one about to start beats one long under way.
  const fresh = due.find(
    (meeting) => nowMs < Date.parse(meeting.startsAt) + MEETING_REMINDER_LEAD_MS,
  );
  return fresh ?? due.at(-1) ?? null;
}

const remember = (list: ReadonlyArray<string>, key: string) => [...list, key].slice(-MEMORY_LIMIT);

/**
 * Moves the reminders to `nowMs`. Returns `state` itself when nothing changed. A pop-up stays
 * until it is dismissed, except that one left unanswered makes way for a later meeting.
 */
export function advanceMeetingReminders(
  state: MeetingReminders,
  input: MeetingReminderInput,
  nowMs: number,
): MeetingReminders {
  let { popup, notice, memory } = state;

  if (popup !== null) {
    const current = popup;
    const listed = input.upcoming.filter((meeting) => meeting.id === current.id);
    const same = listed.find(
      (meeting) => meetingReminderKey(meeting) === meetingReminderKey(current),
    );
    if (same !== undefined) popup = same;
    // It moved: the old time is wrong, and the new one gets its own pop-up.
    else if (listed.length > 0) popup = null;
  }
  const next = duePopup(input.upcoming, memory.shown, nowMs);
  const unanswered =
    popup !== null && nowMs >= Date.parse(popup.startsAt) + MEETING_REMINDER_LEAD_MS;
  if (
    next !== null &&
    (popup === null || (unanswered && Date.parse(next.startsAt) > Date.parse(popup.startsAt)))
  ) {
    popup = next;
    memory = { ...memory, shown: remember(memory.shown, meetingReminderKey(next)) };
  }

  if (notice === null) {
    const found = input.found.find(
      (item) =>
        !memory.noticed.includes(item.meetingId) &&
        item.readAt !== null &&
        nowMs - Date.parse(item.readAt) <= FOUND_READ_WITHIN_MS &&
        nowMs - Date.parse(item.startedAt) <= FOUND_MEETING_WITHIN_MS,
    );
    if (found !== undefined) {
      notice = found;
      memory = { ...memory, noticed: remember(memory.noticed, found.meetingId) };
    }
  }

  return popup === state.popup && notice === state.notice && memory === state.memory
    ? state
    : { popup, notice, memory };
}

/** Calls `tick` with the wall clock, so a machine that slept catches up on the next tick. */
export const runMeetingReminderClock = <E, R>(tick: (nowMs: number) => Effect.Effect<void, E, R>) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap(tick),
    Effect.andThen(Effect.sleep(TICK)),
    Effect.forever,
  );
