import { describe, it, expect, vi, beforeEach } from "vitest";
import { UnrecoverableError } from "bullmq";

const m = vi.hoisted(() => ({
  runMydataSync: vi.fn(),
  recordSyncError: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/country/providers/gr/integrations/mydata/inbound/sync", () => ({
  runMydataSync: m.runMydataSync,
}));
vi.mock(
  "@/lib/country/providers/gr/integrations/mydata/inbound/sync-state",
  () => ({ recordSyncError: m.recordSyncError }),
);

vi.mock("@/lib/tenancy", () => ({
  inOrg: (id: unknown, fn: (db: unknown) => unknown) => {
    expect(id).toEqual({ orgId: ORG });
    return fn({});
  },
}));

import { runMydataIntegrationSync } from "../lib/country/providers/gr/integrations/mydata/inbound/job";
import { MydataInboundError } from "@opentab/country-gr/mydata";

const ORG = "11111111-1111-4111-8111-111111111111";
const records = {
  book: vi.fn(),
  correct: vi.fn(),
  confirmSent: vi.fn(),
  linkCredit: vi.fn(),
  cancel: vi.fn(),
};
const run = () => runMydataIntegrationSync(ORG, "schedule", records);

beforeEach(() => {
  for (const f of Object.values(m)) f.mockClear();
  m.runMydataSync.mockReset();
});

describe("runMydataIntegrationSync", () => {
  it("runs the sync for that org and trigger and reports whether it stopped early", async () => {
    m.runMydataSync.mockResolvedValue({ status: "completed", more: true });
    await expect(run()).resolves.toEqual({ status: "completed", more: true });
    expect(m.runMydataSync).toHaveBeenCalledWith(ORG, {
      trigger: "schedule",
      records,
    });
  });

  it("reports credentials_removed for both ways the sync finds them gone", async () => {
    m.runMydataSync.mockResolvedValue({
      status: "credentials_removed",
      more: false,
    });
    await expect(run()).resolves.toMatchObject({
      status: "credentials_removed",
    });
    m.runMydataSync.mockRejectedValue(new MydataInboundError("no_credentials"));
    await expect(run()).resolves.toEqual({ status: "credentials_removed" });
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
    await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
    expect(m.recordSyncError).toHaveBeenCalledWith({}, ORG, code);
  });

  it("stores AADE error numbers with the code", async () => {
    m.runMydataSync.mockRejectedValue(
      new MydataInboundError("aade_error", { aadeCodes: [101, 104] }),
    );
    await expect(run()).rejects.toThrow("aade_error:101,104");
    expect(m.recordSyncError).toHaveBeenCalledWith(
      {},
      ORG,
      "aade_error:101,104",
    );
  });

  it.each(["server_error", "timeout", "network"] as const)(
    "%s is rethrown as is so BullMQ retries",
    async (code) => {
      const err = new MydataInboundError(code);
      m.runMydataSync.mockRejectedValue(err);
      const thrown = await run().catch((e) => e);
      expect(thrown).toBe(err);
      expect(thrown).not.toBeInstanceOf(UnrecoverableError);
    },
  );

  it("ends normally on a long rate limit and waits for the next tick", async () => {
    m.runMydataSync.mockRejectedValue(
      new MydataInboundError("rate_limited", { retryAfterMs: 600_000 }),
    );
    await expect(run()).resolves.toEqual({
      status: "rate_limited",
    });
    expect(m.recordSyncError).toHaveBeenCalledWith({}, ORG, "rate_limited");
  });

  it("does not swallow an unknown error", async () => {
    m.runMydataSync.mockRejectedValue(new Error("boom"));
    await expect(run()).rejects.toThrow("boom");
    expect(m.recordSyncError).not.toHaveBeenCalled();
  });
});
