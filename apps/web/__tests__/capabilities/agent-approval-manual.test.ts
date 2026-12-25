import { describe, expect, it } from "vitest";
import { policy } from "@/lib/capabilities/proposals/policy";

describe("policy in Manual", () => {
  it.each([
    ["manual", "R0", "run"],
    ["manual", "R1", "ask"],
    ["manual", "R2", "ask"],
    ["manual", "R3", "refuse"],
    [null, "R0", "run"],
    [null, "R1", "ask"],
    [null, "R2", "ask"],
    [null, "R3", "refuse"],
  ] as const)("agent, mode %s, %s -> %s", (mode, risk, decision) => {
    expect(policy({ risk, mode, channel: "agent" })).toBe(decision);
  });
});
