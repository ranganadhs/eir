// oxlint-disable effecttsgo/global-date -- the tests build plain Date values to compare with.
import { describe, expect, it } from "vite-plus/test";

import { parseMeetingCommand, reminderTime } from "./meetings.ts";

const input = {
  tasks: [
    { number: 1, title: "Add a download button" },
    { number: 2, title: "Find out why search is slow" },
  ],
  destinations: [{ skill: "tracker", name: "Tracker item" }],
};

describe("parseMeetingCommand", () => {
  it("reads numbers, names and destinations", () => {
    expect(parseMeetingCommand("1 to my list, make a tracker item for 2", input).steps).toEqual([
      { kind: "list", number: 1 },
      { kind: "skill", number: 2, skill: "tracker" },
    ]);
    expect(parseMeetingCommand("move the search task to my list", input).steps).toEqual([
      { kind: "list", number: 2 },
    ]);
    expect(parseMeetingCommand("all not needed", input).steps).toHaveLength(2);
  });

  it("returns what it does not understand", () => {
    expect(parseMeetingCommand("make it nice", input)).toEqual({
      steps: [],
      unknown: ["make it nice"],
    });
  });
});

describe("reminderTime", () => {
  it("uses the due day when it is ahead, else next Monday", () => {
    const now = new Date(2027, 0, 1, 12);
    expect(reminderTime("2027-01-05", now)).toEqual(new Date(2027, 0, 5, 9));
    expect(reminderTime("Friday", now)).toEqual(new Date(2027, 0, 4, 9));
  });
});
