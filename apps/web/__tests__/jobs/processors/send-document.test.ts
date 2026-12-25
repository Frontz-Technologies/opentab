import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnrecoverableError, type Job } from "bullmq";

// Both country calls are mocks: no tax authority and no database is reached.
const { submitMock, cancelMock } = vi.hoisted(() => ({
  submitMock: vi.fn(),
  cancelMock: vi.fn(),
}));
const { warn, error } = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ info: vi.fn(), warn, error }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/country/submit-document", () => ({
  submitDocument: submitMock,
}));
vi.mock("@/lib/country/cancel-document", () => ({
  cancelDocument: cancelMock,
}));
const inOrgMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tenancy", () => ({
  inOrg: inOrgMock,
  assertOutsideTenantScope: vi.fn(),
}));

import { defineOrgJob } from "@/lib/jobs/define-job";
import {
  processSendDocument,
  sendDocumentPayloadSchema,
} from "@/lib/jobs/processors/send-document";
import { AfterAttemptError } from "@/lib/country/submit-outcome";
import { SEND_IN_PROGRESS_CODE } from "@/lib/config";

const ORG = "11111111-1111-4111-8111-111111111111";
const DOC = "33333333-3333-4333-8333-333333333333";
const payload = { orgId: ORG, documentId: DOC, userId: "u-1", task: "send" };

const handler = defineOrgJob(
  "send-document",
  sendDocumentPayloadSchema,
  (data, ctx) => processSendDocument(data, ctx),
);
const run = (data: unknown) => handler({ id: "1", data } as unknown as Job);

beforeEach(() => {
  submitMock.mockReset().mockResolvedValue([{ kind: "stub", ok: true }]);
  cancelMock.mockReset().mockResolvedValue([{ kind: "stub", ok: true }]);
  inOrgMock.mockReset();
  warn.mockReset();
  error.mockReset();
});

describe("send-document job", () => {
  it("sends with the organisation, the document and the user of the payload", async () => {
    await run(payload);
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0][0]).toEqual({
      orgId: ORG,
      documentId: DOC,
      userId: "u-1",
    });
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("T-30: a payload without a valid organisation fails at once and never retries", async () => {
    for (const bad of [
      { ...payload, orgId: undefined },
      { ...payload, orgId: "not-a-uuid" },
    ]) {
      await expect(run(bad)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(submitMock).not.toHaveBeenCalled();
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("rejects a bad document id, task or user without a call", async () => {
    for (const bad of [
      { ...payload, documentId: "x" },
      { ...payload, task: "resend" },
      { ...payload, task: undefined },
      { ...payload, userId: 5 },
      { ...payload, userId: undefined },
    ]) {
      await expect(run(bad)).rejects.toBeInstanceOf(UnrecoverableError);
    }
    expect(submitMock).not.toHaveBeenCalled();
  });

  it("accepts a job with no user", async () => {
    await run({ ...payload, userId: null });
    expect(submitMock.mock.calls[0][0].userId).toBeNull();
  });

  it("T-26/T-27: a refusal or an unclear answer ends the job, no throw and one call", async () => {
    for (const results of [
      [{ kind: "stub", ok: false, errorCode: "SEND_ALREADY_CONFIRMED" }],
      [{ kind: "stub", ok: false, errorCode: "SEND_UNCLEAR" }],
      [{ kind: "stub", ok: false, errorCode: "SEND_NEEDS_CHECK" }],
      [{ kind: "stub", ok: false, errorCode: SEND_IN_PROGRESS_CODE }],
      [{ kind: "stub", ok: false, error: "Not found" }],
      [],
    ]) {
      submitMock.mockReset().mockResolvedValue(results);
      await expect(run(payload)).resolves.toEqual(results);
      expect(submitMock).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["send", "cancel"])(
    "a refused %s is logged by code, without its message; a success is not",
    async (task) => {
      const results = [
        { kind: "a", ok: true },
        {
          kind: "b",
          ok: false,
          errorCode: "NO_CREDENTIALS",
          submissionId: "s-1",
          error: "Client Papadopoulos",
        },
        { kind: "c", ok: false, error: "Client Papadopoulos" },
      ];
      submitMock.mockResolvedValue(results);
      cancelMock.mockResolvedValue(results);
      await run({ ...payload, task });
      expect(warn.mock.calls.map((c) => c[1])).toEqual([
        {
          orgId: ORG,
          documentId: DOC,
          task,
          kind: "b",
          errorCode: "NO_CREDENTIALS",
          submissionId: "s-1",
        },
        {
          orgId: ORG,
          documentId: DOC,
          task,
          kind: "c",
          errorCode: "UNKNOWN",
          submissionId: undefined,
        },
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("Papadopoulos");
    },
  );

  it("an error before the attempt row was written is thrown, so the queue retries", async () => {
    submitMock.mockRejectedValue(new Error("connection lost"));
    const err = await run(payload).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
    expect(err.message).toBe("connection lost");
  });

  it("an error after the attempt row was written ends the job and is never retried", async () => {
    submitMock.mockRejectedValue(new AfterAttemptError(new Error("db gone")));
    await expect(run(payload)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][1]).toEqual({ orgId: ORG, documentId: DOC });
  });

  it("scopes every read and write to the organisation of the payload", async () => {
    const seen: unknown[] = [];
    const bound = vi.fn(async (fn: (db: unknown) => unknown, o: unknown) => {
      seen.push(o);
      return fn("tx");
    });
    submitMock.mockImplementation(async (_args, deps) => {
      await deps.inOrg({ orgId: ORG, userId: "u-1" }, async (db: unknown) => {
        expect(db).toBe("tx");
      });
      await expect(
        deps.inOrg({ orgId: "other", userId: null }, async () => 1),
      ).rejects.toThrow();
      return [];
    });
    await processSendDocument(payload as never, { inOrg: bound as never });
    expect(bound).toHaveBeenCalledTimes(1);
    expect(seen[0]).toMatchObject({ userId: "u-1" });
    expect(inOrgMock).not.toHaveBeenCalled();
  });
});

describe("send-document job: cancel", () => {
  const cancel = { ...payload, task: "cancel" };

  it("cancels, and does not send", async () => {
    await run(cancel);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(cancelMock.mock.calls[0][0]).toEqual({
      orgId: ORG,
      documentId: DOC,
      userId: "u-1",
    });
    expect(submitMock).not.toHaveBeenCalled();
  });

  it("T-30: a cancel while the send still runs throws, so it is tried again", async () => {
    cancelMock.mockResolvedValue([
      { kind: "stub", ok: false, errorCode: SEND_IN_PROGRESS_CODE },
    ]);
    const err = await run(cancel).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(UnrecoverableError);
  });

  it("T-30: a refused cancel ends the job; a second run with nothing left to cancel ends too", async () => {
    cancelMock.mockResolvedValueOnce([
      { kind: "stub", ok: false, errorCode: "CANCEL_FAILED" },
    ]);
    await expect(run(cancel)).resolves.toHaveLength(1);
    cancelMock.mockResolvedValueOnce([]);
    await expect(run(cancel)).resolves.toEqual([]);
  });
});
