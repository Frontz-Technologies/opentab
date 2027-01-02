import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnrecoverableError } from "bullmq";

const ORG = "11111111-1111-4111-8111-111111111111";

const m = vi.hoisted(() => ({
  run: vi.fn(),
  enabled: vi.fn(),
  enqueue: vi.fn().mockResolvedValue({ id: "j" }),
  unschedule: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn(),
  inOrgCalls: [] as string[],
  credentialRows: [] as { id: string }[],
}));

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn: m.warn, error: vi.fn() }),
}));
vi.mock("@/lib/country", () => ({ enabledIntegrations: m.enabled }));
vi.mock("../../lib/jobs/queues", () => ({
  enqueueIntegrationSync: m.enqueue,
  unscheduleIntegrationSync: m.unschedule,
}));

import { countryIntegrationCredentials } from "@opentab/db/schema";
vi.mock("../../lib/worker/source-records", () => ({
  sourceRecords: vi.fn(async () => ({
    book: vi.fn(),
    correct: vi.fn(),
    cancel: vi.fn(),
  })),
}));
import { processIntegrationSync } from "../../lib/worker/integration-sync";

const ctx = {
  orgId: ORG,
  inOrg: async (fn: (db: unknown) => unknown) => {
    m.inOrgCalls.push(ORG);
    return fn({
      select: () => ({
        from: (table: unknown) => ({
          where: () =>
            Promise.resolve(
              table === countryIntegrationCredentials
                ? m.credentialRows
                : [{ id: ORG, countryCode: "GR" }],
            ),
        }),
      }),
    });
  },
} as never;
const data = { orgId: ORG, kind: "mydata", trigger: "schedule" as const };
const integration = { kind: "mydata", sync: { everyMs: 1, run: m.run } };

beforeEach(() => {
  vi.clearAllMocks();
  m.inOrgCalls.length = 0;
  m.credentialRows.length = 0;
  m.enabled.mockResolvedValue([integration]);
  m.run.mockResolvedValue({ status: "completed" });
});

describe("processIntegrationSync", () => {
  it("runs the integration's sync for that org and trigger", async () => {
    await expect(processIntegrationSync(data, ctx)).resolves.toEqual({
      status: "completed",
    });
    expect(m.run).toHaveBeenCalledWith(ORG, "schedule", expect.anything());
    expect(m.unschedule).not.toHaveBeenCalled();
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("does not run anything when the integration is not enabled for the org", async () => {
    m.enabled.mockResolvedValue([]);
    await expect(processIntegrationSync(data, ctx)).resolves.toEqual({
      status: "not_enabled",
    });
    expect(m.run).not.toHaveBeenCalled();
    expect(m.warn).toHaveBeenCalledWith(
      "integration sync skipped: not enabled",
      expect.objectContaining({ orgId: ORG, kind: "mydata" }),
    );
  });

  it("stops the schedule of an org that has no active credential for the kind", async () => {
    m.enabled.mockResolvedValue([]);
    m.credentialRows.length = 0;
    await processIntegrationSync(data, ctx);
    expect(m.unschedule).toHaveBeenCalledWith("mydata", ORG);
  });

  it("leaves the schedule alone when the credential is active but the integration is off", async () => {
    m.enabled.mockResolvedValue([]);
    m.credentialRows.push({ id: "cred" });
    await processIntegrationSync(data, ctx);
    expect(m.unschedule).not.toHaveBeenCalled();
  });

  it("does not run an integration that declares no sync", async () => {
    m.enabled.mockResolvedValue([{ kind: "mydata" }]);
    await expect(processIntegrationSync(data, ctx)).resolves.toEqual({
      status: "not_enabled",
    });
    expect(m.run).not.toHaveBeenCalled();
  });

  it("does not run another kind that the org has on", async () => {
    m.enabled.mockResolvedValue([{ ...integration, kind: "zz-sync" }]);
    await processIntegrationSync(data, ctx);
    expect(m.run).not.toHaveBeenCalled();
  });

  it("queues a follow-up run, delayed and not deduplicated, when the sync stopped early", async () => {
    m.run.mockResolvedValue({ status: "completed", more: true });
    await processIntegrationSync(data, ctx);
    expect(m.enqueue).toHaveBeenCalledWith("mydata", ORG, "continue", {
      delay: 60_000,
    });
  });

  it("stops the schedule when the sync finds the credentials gone, and says so", async () => {
    m.run.mockResolvedValue({ status: "credentials_removed" });
    await expect(processIntegrationSync(data, ctx)).resolves.toEqual({
      status: "credentials_removed",
    });
    expect(m.unschedule).toHaveBeenCalledWith("mydata", ORG);
    expect(m.warn).toHaveBeenCalledWith(
      "integration scheduler stopped: credentials removed",
      expect.objectContaining({ orgId: ORG, kind: "mydata" }),
    );
  });

  it("lets a failure of the sync through so the job retries", async () => {
    m.run.mockRejectedValue(new Error("down"));
    await expect(processIntegrationSync(data, ctx)).rejects.toThrow("down");
    m.run.mockRejectedValue(new UnrecoverableError("auth"));
    await expect(processIntegrationSync(data, ctx)).rejects.toThrow(
      UnrecoverableError,
    );
  });
});
