import { describe, expect, it } from "@effect/vitest";
import type { UpcomingMeeting } from "@t3tools/contracts/meetings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  advanceMeetingReminders,
  emptyMeetingReminders,
  meetingCountdown,
  meetingJoinUrl,
  runMeetingReminderClock,
  type MeetingReminderInput,
  type MeetingReminders,
} from "./meetingReminders.ts";

const MINUTE = 60_000;
const at = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(minutes * MINUTE));

const meeting = (id: string, start: number, joinUrl: string | null = "https://call.example/a") =>
  ({
    id,
    title: id,
    startsAt: at(start),
    endsAt: at(start + 30),
    joinUrl,
    people: [],
    openTasks: [],
  }) as UpcomingMeeting;

/** Runs the clock and records each new pop-up with the minute it appeared. */
const harness = Effect.fn("harness")(function* (initial: MeetingReminders) {
  const seen: Array<string> = [];
  const world = { input: { upcoming: [], found: [] } as MeetingReminderInput, state: initial };
  const fiber = yield* runMeetingReminderClock((now) =>
    Effect.sync(() => {
      const next = advanceMeetingReminders(world.state, world.input, now);
      if (next.popup !== null && next.popup !== world.state.popup) {
        seen.push(`${next.popup.id} at ${Math.floor(now / MINUTE)}`);
      }
      world.state = next;
    }),
  ).pipe(Effect.forkChild);
  const answer = () => {
    world.state = { ...world.state, popup: null };
  };
  return { world, seen, answer, stop: Fiber.interrupt(fiber) };
});

describe("meeting reminders", () => {
  it.effect("shows one pop-up five minutes before, and again only for a new time", () =>
    Effect.gen(function* () {
      const { world, seen, answer } = yield* harness(emptyMeetingReminders);
      world.input = { upcoming: [meeting("a", 20), meeting("no-link", 20, null)], found: [] };
      yield* TestClock.adjust("14 minutes");
      expect(seen).toEqual([]);
      yield* TestClock.adjust("2 minutes");
      expect(seen).toEqual(["a at 15"]);
      answer();
      yield* TestClock.adjust("10 minutes");
      expect(seen).toEqual(["a at 15"]);
      world.input = { upcoming: [meeting("a", 60)], found: [] };
      yield* TestClock.adjust("30 minutes");
      expect(seen).toEqual(["a at 15", "a at 55"]);
    }),
  );

  it.effect("shows nothing twice after a restart", () =>
    Effect.gen(function* () {
      const first = yield* harness(emptyMeetingReminders);
      first.world.input = { upcoming: [meeting("a", 5)], found: [] };
      yield* TestClock.adjust("1 minute");
      yield* first.stop;
      const second = yield* harness({ ...emptyMeetingReminders, memory: first.world.state.memory });
      second.world.input = first.world.input;
      yield* TestClock.adjust("2 minutes");
      expect(second.seen).toEqual([]);
    }),
  );

  it.effect("catches up after sleep while the meeting is still going", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(40 * MINUTE);
      const { world, seen } = yield* harness(emptyMeetingReminders);
      world.input = { upcoming: [meeting("over", 0), meeting("going", 20)], found: [] };
      yield* TestClock.adjust("1 minute");
      expect(seen).toEqual(["going at 40"]);
      expect(meetingCountdown(world.state.popup!, 40 * MINUTE)).toMatchObject({
        phase: "running",
        minutes: 10,
      });
    }),
  );

  it.effect("keeps an unanswered pop-up until the next meeting is due", () =>
    Effect.gen(function* () {
      const { world, seen } = yield* harness(emptyMeetingReminders);
      world.input = { upcoming: [meeting("a", 10), meeting("b", 40)], found: [] };
      yield* TestClock.adjust("34 minutes");
      expect(world.state.popup?.id).toBe("a");
      yield* TestClock.adjust("2 minutes");
      expect(seen).toEqual(["a at 5", "b at 35"]);
    }),
  );

  it("announces found tasks once per meeting and skips backlog", () => {
    const found = (meetingId: string, readAt: number) => ({
      meetingId,
      title: meetingId,
      count: 2,
      startedAt: at(0),
      readAt: at(readAt),
    });
    const input = { upcoming: [], found: [found("old", 0), found("new", 100)] };
    const first = advanceMeetingReminders(emptyMeetingReminders, input, 101 * MINUTE);
    expect(first.notice?.meetingId).toBe("new");
    const later = advanceMeetingReminders({ ...first, notice: null }, input, 102 * MINUTE);
    expect(later.notice).toBeNull();
  });

  it("only joins over https", () => {
    expect(meetingJoinUrl("https://call.example/a")).toBe("https://call.example/a");
    expect(meetingJoinUrl("http://call.example/a")).toBeNull();
    expect(meetingJoinUrl("file:///etc/passwd")).toBeNull();
    expect(meetingJoinUrl("not a link")).toBeNull();
  });
});
