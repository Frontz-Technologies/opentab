import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  countryIntegrationSubmissions,
  INVOICE_STATUS,
} from "@opentab/db/schema";

const {
  dbHolder,
  getProviderMock,
  recordActivityMock,
  submitMock,
  cancelMock,
} = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getProviderMock: vi.fn(),
  recordActivityMock: vi.fn().mockResolvedValue(undefined),
  submitMock: vi.fn().mockResolvedValue({ ok: true, externalId: "X" }),
  cancelMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/country", () => ({
  getCountryProvider: getProviderMock,
}));

vi.mock("@/lib/activities/record", () => ({
  recordActivity: recordActivityMock,
}));

import {
  submitInvoiceThroughPlugins,
  cancelInvoiceOnPlugins,
} from "../lib/country/submit-invoice";
import { remoteCopiesOf } from "../lib/country/remote-copy";

describe("invoice submit and cancel: direct submission switch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let invoiceId: string;
  let orgCtx: { id: string; taxId: string; countryCode: string };

  function stubProvider() {
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "Stub",
          requiresCredentials: false,
          submit: submitMock,
          cancel: cancelMock,
        },
      ],
    });
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test Org",
        slug: "test-org-direct-switch",
        countryCode: "GR",
      })
      .returning();
    orgId = org.id;

    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Test Client" })
      .returning();

    const [inv] = await ctx.db
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        invoiceNumber: "INV-0001",
        issueDate: "2026-04-25",
        contactName: "Test Client",
        status: INVOICE_STATUS.SENT,
      })
      .returning();
    invoiceId = inv.id;

    orgCtx = { id: orgId, taxId: "123456789", countryCode: "GR" };
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    submitMock.mockClear();
    cancelMock.mockClear();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses to submit and writes no row when the switch is off", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    stubProvider();

    const results = await submitInvoiceThroughPlugins(invoiceId, orgCtx, null);

    expect(results).toHaveLength(1);
    expect(results[0].kind).toBe("unknown");
    expect(results[0].ok).toBe(false);
    expect(results[0].errorCode).toBe("DIRECT_SUBMISSION_DISABLED");
    expect(submitMock).not.toHaveBeenCalled();

    const rows = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.orgId, orgId));
    expect(rows).toHaveLength(0);
  });

  it("refuses to cancel when the switch is off", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    stubProvider();

    const results = await cancelInvoiceOnPlugins(invoiceId, orgCtx);

    expect(results).toHaveLength(1);
    expect(results[0].kind).toBe("unknown");
    expect(results[0].ok).toBe(false);
    expect(results[0].errorCode).toBe("DIRECT_SUBMISSION_DISABLED");
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it("returns [] for a provider without integrations when the switch is off", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    getProviderMock.mockReturnValue({ code: "GR", integrations: [] });

    expect(await submitInvoiceThroughPlugins(invoiceId, orgCtx, null)).toEqual(
      [],
    );
    expect(await cancelInvoiceOnPlugins(invoiceId, orgCtx)).toEqual([]);
  });

  it("submits when the variable is on", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    stubProvider();

    const results = await submitInvoiceThroughPlugins(invoiceId, orgCtx, null);

    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(submitMock).toHaveBeenCalledTimes(1);

    const rows = await dbHolder.current
      .select()
      .from(countryIntegrationSubmissions)
      .where(eq(countryIntegrationSubmissions.orgId, orgId));
    expect(rows).toHaveLength(1);
  });

  it("an integration without a cancel reports the confirmed copy as not cancellable", async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [{ kind: "mydata", label: "Stub", submit: submitMock }],
    });

    const results = await cancelInvoiceOnPlugins(invoiceId, orgCtx);

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      kind: "mydata",
      ok: false,
      errorCode: "CANCEL_UNSUPPORTED",
    });
    expect(remoteCopiesOf(["mydata"], results)).toEqual([
      { kind: "mydata", cancelled: false, reason: "no_cancel" },
    ]);
  });

  it("a confirmed copy that no integration answers for is reported, not dropped", () => {
    expect(remoteCopiesOf(["mydata", "other"], [])).toEqual([
      { kind: "mydata", cancelled: false, reason: "no_cancel" },
      { kind: "other", cancelled: false, reason: "no_cancel" },
    ]);
  });
});
