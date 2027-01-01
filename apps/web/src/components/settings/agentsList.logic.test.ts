import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { agentState, weekUsedPercent } from "./agentsList.logic";

const provider = (patch: Record<string, unknown> = {}) =>
  ({
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    ...patch,
  }) as unknown as ServerProvider;

describe("agentState", () => {
  it("offers setup, sign-in or management from what the server reports", () => {
    expect(agentState(undefined, true)).toBe("notSetUp");
    expect(agentState(provider(), false)).toBe("notSetUp");
    expect(agentState(provider({ installed: false }), true)).toBe("notSetUp");
    expect(agentState(provider({ auth: { status: "unauthenticated" } }), true)).toBe("signedOut");
    expect(agentState(provider({ status: "error" }), true)).toBe("attention");
    expect(agentState(provider(), true)).toBe("ready");
  });
});

describe("weekUsedPercent", () => {
  it("reads the account-wide weekly window only", () => {
    const usageLimits = {
      windows: [
        { kind: "session", usedPercent: 90 },
        { kind: "weekly", usedPercent: 70, modelIds: ["one-model"] },
        { kind: "weekly", usedPercent: 37.6 },
      ],
    };
    expect(weekUsedPercent(provider({ usageLimits }))).toBe(38);
    expect(weekUsedPercent(provider())).toBeNull();
  });
});
