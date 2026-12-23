import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const limit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) },
}));

import { contextForAgent, contextForWeb, forThread } from "@/lib/capabilities";

describe("contextForAgent", () => {
  beforeEach(() => {
    getSession.mockReset();
    limit.mockReset();
    getSession.mockResolvedValue({
      user: { id: "u1", locale: "el" },
      org: { id: "o1", countryCode: "GR", defaultCurrency: "EUR" },
      role: "admin",
    });
    limit.mockResolvedValue([{ timezone: "UTC" }]);
  });

  it("builds an agent context from the session", async () => {
    const ctx = await contextForAgent({ threadId: null });
    expect(ctx.channel).toBe("agent");
    expect(ctx.actor).toEqual({ kind: "agent", threadId: null });
    expect(ctx.principal).toEqual({ orgId: "o1", userId: "u1", role: "admin" });
  });

  it("carries the thread and approval mode", async () => {
    const ctx = await contextForAgent({ threadId: "t1", approvalMode: "auto" });
    expect(ctx.actor).toEqual({ kind: "agent", threadId: "t1" });
    expect(ctx.approvalMode).toBe("auto");
  });

  it("forThread copies the context with the thread and leaves the source", async () => {
    const source = await contextForWeb();
    const ctx = forThread(source, "t9");
    expect(ctx.actor).toEqual({ kind: "agent", threadId: "t9" });
    expect(ctx.channel).toBe(source.channel);
    expect(ctx.principal).toEqual(source.principal);
    expect(source.actor).toEqual({ kind: "user" });
  });
});
