import { describe, it, expect, vi, beforeEach } from "vitest";

const { getSessionMock, submitMock, cancelMock } = vi.hoisted(() => ({
  getSessionMock: vi.fn(),
  submitMock: vi.fn(),
  cancelMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country/submit-invoice", () => ({
  submitInvoiceThroughPlugins: submitMock,
  cancelInvoiceOnPlugins: cancelMock,
}));

import {
  retryIntegrationSubmission,
  cancelIntegrationSubmission,
} from "../app/(app)/invoices/integration-actions";

const defaultSession = {
  org: { id: "org-1", taxId: null, countryCode: "GR" },
  user: { id: "user-1" },
  role: "owner",
};

const refusal = [
  {
    kind: "unknown",
    ok: false,
    errorCode: "DIRECT_SUBMISSION_DISABLED",
    error: "Direct submission is turned off",
  },
];

beforeEach(() => {
  getSessionMock.mockReset();
  submitMock.mockReset();
  cancelMock.mockReset();

  getSessionMock.mockResolvedValue(defaultSession);
  submitMock.mockResolvedValue(refusal);
  cancelMock.mockResolvedValue(refusal);
});

describe("integration actions with direct submission off", () => {
  it("retryIntegrationSubmission returns the refusal code", async () => {
    const result = await retryIntegrationSubmission("inv-1");
    expect(result).toMatchObject({
      success: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
  });

  it("cancelIntegrationSubmission returns the refusal code", async () => {
    const result = await cancelIntegrationSubmission("inv-1");
    expect(result).toMatchObject({
      success: false,
      errorCode: "DIRECT_SUBMISSION_DISABLED",
    });
  });

  it("retryIntegrationSubmission still succeeds when all integrations are ok", async () => {
    submitMock.mockResolvedValue([{ kind: "mydata", ok: true }]);
    const result = await retryIntegrationSubmission("inv-1");
    expect(result).toEqual({ success: true });
  });

  it("retryIntegrationSubmission rejects without a session", async () => {
    getSessionMock.mockResolvedValue(null);
    await expect(retryIntegrationSubmission("inv-1")).rejects.toThrow(
      "Unauthorized",
    );
  });
});
