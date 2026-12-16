import { describe, it, expect, vi, beforeEach } from "vitest";
import { UnrecoverableError } from "bullmq";

const m = vi.hoisted(() => ({
  runMydataSync: vi.fn(),
  recordSyncError: vi.fn().mockResolvedValue(undefined),
  enqueueMydataSync: vi.fn().mockResolvedValue({ id: "j" }),
  unscheduleMydataSync: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/country/providers/gr/integrations/mydata/inbound/sync", () => ({
  runMydataSync: m.runMydataSync,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/sync-state",
  () => ({ recordSyncError: m.recordSyncError }),
);
vi.mock("@/lib/jobs", () => ({
  enqueueMydataSync: m.enqueueMydataSync,
  unscheduleMydataSync: m.unscheduleMydataSync,
}));

import { processMydataSync } from "../lib/country/providers/gr/integrations/mydata/inbound/job";
import { MydataInboundError } from "../lib/country/providers/gr/integrations/mydata/inbound/errors";

const ORG = "11111111-1111-4111-8111-111111111111";
const payload = { orgId: ORG, trigger: "schedule" };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockClear();
  m.runMydataSync.mockReset();
});

describe("processMydataSync", () => {
  it("rejects a malformed payload before running anything", async () => {
    for (const bad of [
      null,
      {},
      { orgId: "x", trigger: "schedule" },
      { orgId: ORG, trigger: "now" },
    ]) {
      await expect(processMydataSync(bad)).rejects.toThrow();
    }
    expect(m.runMydataSync).not.toHaveBeenCalled();
  });

  it("runs the sync for that org and queues a follow-up when it stopped early", async () => {
    m.runMydataSync.mockResolvedValue({ status: "completed", more: true });
    await expect(processMydataSync(payload)).resolves.toEqual({
      status: "completed",
    });
    expect(m.runMydataSync).toHaveBeenCalledWith(ORG, { trigger: "schedule" });
    expect(m.enqueueMydataSync).toHaveBeenCalledWith(ORG, "continue", {
      delay: 60_000,
    });
  });

  it("queues no follow-up when the run is complete", async () => {
    m.runMydataSync.mockResolvedValue({ status: "completed", more: false });
    await processMydataSync(payload);
    expect(m.enqueueMydataSync).not.toHaveBeenCalled();
  });

  it("removes the scheduler when the credentials are gone", async () => {
    m.runMydataSync.mockResolvedValue({
      status: "credentials_removed",
      more: false,
    });
    await processMydataSync(payload);
    expect(m.unscheduleMydataSync).toHaveBeenCalledWith(ORG);
    m.unscheduleMydataSync.mockClear();
    m.runMydataSync.mockRejectedValue(new MydataInboundError("no_credentials"));
    await expect(processMydataSync(payload)).resolves.toEqual({
      status: "credentials_removed",
    });
    expect(m.unscheduleMydataSync).toHaveBeenCalledWith(ORG);
  });

  it.each([
    "auth",
    "endpoint_not_found",
    "invalid_document",
    "pagination_loop",
    "aade_error",
    "redirect",
  ] as const)("%s is unrecoverable and its code is stored", async (code) => {
    m.runMydataSync.mockRejectedValue(new MydataInboundError(code));
    await expect(processMydataSync(payload)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(m.recordSyncError).toHaveBeenCalledWith(ORG, code);
  });

  it("stores AADE error numbers with the code", async () => {
    m.runMydataSync.mockRejectedValue(
      new MydataInboundError("aade_error", { aadeCodes: [101, 104] }),
    );
    await expect(processMydataSync(payload)).rejects.toThrow(
      "aade_error:101,104",
    );
    expect(m.recordSyncError).toHaveBeenCalledWith(ORG, "aade_error:101,104");
  });

  it.each(["server_error", "timeout", "network"] as const)(
    "%s is rethrown as is so BullMQ retries",
    async (code) => {
      const err = new MydataInboundError(code);
      m.runMydataSync.mockRejectedValue(err);
      const thrown = await processMydataSync(payload).catch((e) => e);
      expect(thrown).toBe(err);
      expect(thrown).not.toBeInstanceOf(UnrecoverableError);
    },
  );

  it("ends normally on a long rate limit and waits for the next tick", async () => {
    m.runMydataSync.mockRejectedValue(
      new MydataInboundError("rate_limited", { retryAfterMs: 600_000 }),
    );
    await expect(processMydataSync(payload)).resolves.toEqual({
      status: "rate_limited",
    });
    expect(m.recordSyncError).toHaveBeenCalledWith(ORG, "rate_limited");
  });

  it("does not swallow an unknown error", async () => {
    m.runMydataSync.mockRejectedValue(new Error("boom"));
    await expect(processMydataSync(payload)).rejects.toThrow("boom");
    expect(m.recordSyncError).not.toHaveBeenCalled();
  });
});
