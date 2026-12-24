import { describe, it, expect, beforeEach, vi } from "vitest";

const m = vi.hoisted(() => ({
  schedule: vi.fn(),
  enqueue: vi.fn(),
  unschedule: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@/lib/jobs", () => ({
  scheduleIntegrationSync: m.schedule,
  enqueueIntegrationSync: m.enqueue,
  unscheduleIntegrationSync: m.unschedule,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/sync-state",
  () => ({ clearAuthError: m.clear }),
);

import { onMydataCredentialsSaved } from "@/lib/country/providers/gr/integrations/mydata/inbound/credential-hooks";

describe("onMydataCredentialsSaved", () => {
  beforeEach(() => {
    Object.values(m).forEach((fn) => fn.mockReset());
    m.clear.mockResolvedValue(1);
  });

  it("does not wait for a queue that never answers (Redis down)", async () => {
    m.schedule.mockReturnValue(new Promise(() => {}));
    const outcome = await Promise.race([
      onMydataCredentialsSaved("org-1").then(() => "returned"),
      new Promise((r) => setTimeout(() => r("blocked"), 500)),
    ]);
    expect(outcome).toBe("returned");
  });

  it("does not throw when scheduling or the immediate run fails", async () => {
    m.schedule.mockRejectedValue(new Error("redis down"));
    await expect(onMydataCredentialsSaved("org-1")).resolves.toBeUndefined();
    m.schedule.mockResolvedValue(undefined);
    m.enqueue.mockRejectedValue(new Error("redis down"));
    await expect(onMydataCredentialsSaved("org-1")).resolves.toBeUndefined();
  });

  it("schedules, and queues a run when an error was cleared", async () => {
    m.schedule.mockResolvedValue(undefined);
    m.enqueue.mockResolvedValue(undefined);
    await onMydataCredentialsSaved("org-1");
    await vi.waitFor(() =>
      expect(m.enqueue).toHaveBeenCalledWith("mydata", "org-1", "manual"),
    );
    expect(m.schedule).toHaveBeenCalledWith(
      "mydata",
      "org-1",
      4 * 60 * 60 * 1000,
    );
  });
});
