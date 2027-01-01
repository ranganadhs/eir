import { describe, expect, it } from "vite-plus/test";

import {
  accountIn,
  gmailUnread,
  googleAppOf,
  isGoogleUrl,
  makeRepeatFilter,
} from "./googleSites.ts";

describe("googleSites", () => {
  it("keeps the windows on Google and grants only the three sites", () => {
    expect(isGoogleUrl("https://accounts.google.co.in/accounts/SetSID")).toBe(true);
    for (const url of [
      "https://google.com.evil.example/",
      "https://accounts.google.evil.example/",
      "http://mail.google.com/",
      "https://evilgoogle.com/",
    ]) {
      expect(isGoogleUrl(url)).toBe(false);
    }
    expect(googleAppOf("https://chat.google.com/app")).toBe("chat");
    expect(googleAppOf("https://docs.google.com/")).toBeNull();
    expect(googleAppOf("http://mail.google.com/")).toBeNull();
  });

  it("reads the account and the unread count from Gmail's title", () => {
    expect(accountIn("Inbox - made.up@example.co.in - Gmail")).toBe("made.up@example.co.in");
    expect(gmailUnread("Inbox (1,204) - made.up@example.com - Gmail")).toBe(1204);
    expect(gmailUnread("Inbox - made.up@example.com - Gmail")).toBe(0);
    expect(gmailUnread("Lunch (3) - made.up@example.com - Gmail")).toBeNull();
  });

  it("drops a repeat only for a moment", () => {
    const repeated = makeRepeatFilter();
    expect(repeated("a", 0)).toBe(false);
    expect(repeated("a", 5_000)).toBe(true);
    expect(repeated("a", 20_000)).toBe(false);
  });
});
