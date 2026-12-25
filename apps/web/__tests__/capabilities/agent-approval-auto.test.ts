import { describe, expect, it } from "vitest";
import { policy } from "@/lib/capabilities/proposals/policy";

describe("policy in Auto", () => {
  it.each([
    ["R0", "run"],
    ["R1", "run"],
    ["R2", "ask"],
    ["R3", "refuse"],
  ] as const)("agent, %s -> %s", (risk, decision) => {
    expect(policy({ risk, mode: "auto", channel: "agent" })).toBe(decision);
  });

  it.each([
    ["manual", "R0", "run"],
    ["manual", "R1", "ask"],
    ["manual", "R2", "ask"],
    ["manual", "R3", "refuse"],
    ["auto", "R0", "run"],
    ["auto", "R1", "ask"],
    ["auto", "R2", "ask"],
    ["auto", "R3", "refuse"],
    [null, "R1", "ask"],
  ] as const)("MCP, mode %s, %s -> %s", (mode, risk, decision) => {
    expect(policy({ risk, mode, channel: "mcp" })).toBe(decision);
  });
});
