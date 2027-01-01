import { describe, expect, it } from "@effect/vitest";
import type { UpcomingMeeting } from "@t3tools/contracts/meetings";

import { meetingPopupAction, meetingPopupHtml } from "./meetingPopupPage.ts";

describe("meeting pop-up page", () => {
  it("shows calendar text as text, never as markup", () => {
    const hostile = '<a href="https://meeting-popup.invalid/join">__body__</a>';
    const html = meetingPopupHtml(
      {
        id: "a",
        title: hostile,
        startsAt: "2030-01-01T10:00:00.000Z",
        endsAt: "2030-01-01T10:30:00.000Z",
        joinUrl: "https://call.example/a",
        people: [hostile],
        openTasks: [{ title: hostile, owner: hostile, done: false }],
      } as UpcomingMeeting,
      Date.parse("2030-01-01T09:55:00.000Z"),
      true,
      String,
    );
    expect(html).not.toContain(hostile);
    expect(html).toContain("&lt;a href=");
  });

  it("acts only on its own buttons", () => {
    expect(meetingPopupAction("https://meeting-popup.invalid/join")).toBe("join");
    expect(meetingPopupAction("https://meeting-popup.invalid/other")).toBeNull();
    expect(meetingPopupAction("https://call.example/join")).toBeNull();
  });
});
