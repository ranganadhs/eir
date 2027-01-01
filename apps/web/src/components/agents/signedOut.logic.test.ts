import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { EMPTY_SIGN_IN_WATCH, watchSignIns } from "./signedOut.logic";

const account = (status: string, enabled = true) =>
  [{ instanceId: "work", enabled, auth: { status } }] as unknown as ReadonlyArray<ServerProvider>;

const run = (...statuses: ReadonlyArray<string>) =>
  statuses.reduce((watch, status) => watchSignIns(watch, account(status)), EMPTY_SIGN_IN_WATCH)
    .signedOut;

describe("watchSignIns", () => {
  it("reports only an account that was seen signed in", () => {
    expect(run("unauthenticated")).toEqual([]);
    expect(run("authenticated", "unauthenticated")).toEqual(["work"]);
    expect(run("authenticated", "unknown", "unauthenticated")).toEqual(["work"]);
  });

  it("clears once the account is back", () => {
    expect(run("authenticated", "unauthenticated", "authenticated")).toEqual([]);
  });
});
