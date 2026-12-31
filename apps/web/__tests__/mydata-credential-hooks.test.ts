import { describe, it, expect, beforeEach, vi } from "vitest";

const m = vi.hoisted(() => ({
  schedule: vi.fn(),
  enqueue: vi.fn(),
  unschedule: vi.fn(),
}));

vi.mock("@/lib/jobs", () => ({
  scheduleIntegrationSync: m.schedule,
  enqueueIntegrationSync: m.enqueue,
  unscheduleIntegrationSync: m.unschedule,
}));

import { onMydataCredentialsSaved } from "@/lib/country/providers/gr/integrations/mydata/inbound/credential-hooks";

describe("onMydataCredentialsSaved", () => {
  beforeEach(() => {
    Object.values(m).forEach((fn) => fn.mockReset());
  });

  it("does not wait for a queue that never answers (Redis down)", async () => {
    m.schedule.mockReturnValue(new Promise(() => {}));
    const outcome = await Promise.race([
      onMydataCredentialsSaved("org-1", true).then(() => "returned"),
      new Promise((r) => setTimeout(() => r("blocked"), 500)),
    ]);
    expect(outcome).toBe("returned");
  });

  it("does not throw when scheduling or the immediate run fails", async () => {
    m.schedule.mockRejectedValue(new Error("redis down"));
    await expect(
      onMydataCredentialsSaved("org-1", true),
    ).resolves.toBeUndefined();
    m.schedule.mockResolvedValue(undefined);
    m.enqueue.mockRejectedValue(new Error("redis down"));
    await expect(
      onMydataCredentialsSaved("org-1", true),
    ).resolves.toBeUndefined();
  });

  it("schedules, and queues a run when asked to", async () => {
    m.schedule.mockResolvedValue(undefined);
    m.enqueue.mockResolvedValue(undefined);
    await onMydataCredentialsSaved("org-1", true);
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
