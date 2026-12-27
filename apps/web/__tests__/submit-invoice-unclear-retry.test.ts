import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { desc, eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// Retry after an unclear send asks the authority first. The integration is a
// stub: nothing here calls a tax authority.

const { dbHolder, getProviderMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getProviderMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/country", () => ({ getCountryProvider: getProviderMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE } from "@/lib/entities";
import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";

// Sending to the tax system is off by default; these tests exercise it.
vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("Retry after an unclear send", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let contactId: string;
  let n = 0;

  const submit = vi.fn();
  const findSent = vi.fn();
  const integration: Record<string, unknown> = {
    kind: "mydata",
    label: "myDATA stub",
    requiresCredentials: false,
    submit,
    findSent,
  };

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a-retry", countryCode: "GR" })
      .returning();
    const [other] = await ctx.db
      .insert(organisations)
      .values({ name: "Org B", slug: "org-b-retry", countryCode: "GR" })
      .returning();
    orgId = org.id;
    otherOrgId = other.id;
    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    contactId = contact.id;
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [integration],
    });
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    submit.mockReset().mockResolvedValue({
      ok: true,
      externalId: "400000000099",
    });
    findSent.mockReset().mockResolvedValue({ state: "not_found" });
  });

  const db = () => dbHolder.current;
  const SENT = { sentIssuer: { taxId: "123456789", country: "GR" } };
  const org = (id = orgId) => ({ id, taxId: "123456789", countryCode: "GR" });

  /** An invoice with one earlier attempt, as a row of the given shape. */
  async function invoiceWith(
    row: Partial<typeof submissions.$inferInsert> | null,
    ageMinutes = 0,
  ) {
    const [inv] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId,
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-04-25",
        contactName: "Client",
        status: INVOICE_STATUS.SENT,
      })
      .returning();
    if (row) {
      const [r] = await db()
        .insert(submissions)
        .values({
          orgId,
          countryCode: "GR",
          kind: "mydata",
          invoiceId: inv.id,
          status: STATUS.FAILED,
          attemptCount: 1,
          requestJson: SENT,
          ...row,
        })
        .returning();
      if (ageMinutes) {
        await db().execute(
          sql`update country_integration_submission set updated_at = now() - make_interval(mins => ${ageMinutes}) where id = ${r.id}`,
        );
      }
    }
    return inv;
  }

  const rows = (invoiceId: string) =>
    db().select().from(submissions).where(eq(submissions.invoiceId, invoiceId));

  it("AC-3: a found MARK confirms the row and sends nothing", async () => {
    findSent.mockResolvedValue({
      state: "found",
      externalId: "400000000123",
      qrUrl: "https://qr.example/1",
      documentType: "2.1",
    });
    const inv = await invoiceWith({
      errorCode: "SEND_UNCLEAR",
      errorMessage: "transport:timeout",
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true, externalId: "400000000123" }]);
    expect(submit).not.toHaveBeenCalled();
    const all = await rows(inv.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "400000000123",
      qrUrl: "https://qr.example/1",
      requestJson: { documentType: "2.1" },
      errorCode: null,
      errorMessage: null,
    });
    expect(all[0].submittedAt).not.toBeNull();
    const [after] = await db()
      .select()
      .from(invoices)
      .where(eq(invoices.id, inv.id));
    expect(after.status).toBe(inv.status);
  });

  it("E-8: the lookup asks with the tax ID the attempt was sent under; under another one, not found is unknown", async () => {
    const stored = { sentIssuer: { taxId: "555555555", country: "GR" } };
    findSent.mockResolvedValue({ state: "not_found" });
    const inv = await invoiceWith({
      errorCode: "SEND_UNCLEAR",
      requestJson: stored,
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(findSent).toHaveBeenCalledWith(
      expect.objectContaining({ orgTaxId: "555555555" }),
    );
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    findSent.mockResolvedValue({ state: "found", externalId: "400000000555" });
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: true, externalId: "400000000555" },
    ]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("E-8: an attempt from before the issuer was stored is never looked up: unknown, nothing sent", async () => {
    const inv = await invoiceWith({
      errorCode: "SEND_UNCLEAR",
      requestJson: null,
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("C-3: the activity of a found send is written on the open transaction's connection", async () => {
    findSent.mockResolvedValue({ state: "found", externalId: "400000000127" });
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    vi.mocked(recordActivity).mockClear();
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(recordActivity).toHaveBeenCalledTimes(1);
    const [entry, connection] = vi.mocked(recordActivity).mock.calls[0];
    expect(entry).toMatchObject({ type: ACTIVITY_TYPE.MYDATA_CONFIRMED });
    // A second connection of the pool would be the shared db itself.
    expect(connection).toBeDefined();
    expect(connection).not.toBe(db());
  });

  it("AC-3: a row from before this change (no code, no reply) is unclear", async () => {
    findSent.mockResolvedValue({ state: "found", externalId: "400000000124" });
    const inv = await invoiceWith({ errorCode: null });
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(findSent).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("AC-4: no match sends once on the claimed row", async () => {
    const inv = await invoiceWith({
      errorCode: "SEND_UNCLEAR",
      errorMessage: "transport:timeout",
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(findSent).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    const all = await rows(inv.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "400000000099",
      errorCode: null,
      errorMessage: null,
    });
  });

  it.each([
    ["could not check", () => findSent.mockResolvedValue({ state: "unknown" })],
    ["threw", () => findSent.mockRejectedValue(new Error("secret host"))],
  ])(
    "AC-5: a check that %s sends nothing and stays retryable",
    async (_n, arrange) => {
      arrange();
      const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
      const results = await submitInvoiceThroughPlugins(inv.id, org());
      expect(results).toMatchObject([
        { ok: false, errorCode: "SEND_CHECK_FAILED" },
      ]);
      expect(JSON.stringify(results)).not.toContain("secret host");
      expect(submit).not.toHaveBeenCalled();
      const [row] = await rows(inv.id);
      expect(row).toMatchObject({
        status: STATUS.FAILED,
        errorCode: "SEND_UNCLEAR",
      });
      // The next click is still checked, not sent blind.
      findSent.mockResolvedValue({ state: "not_found" });
      await submitInvoiceThroughPlugins(inv.id, org());
      expect(submit).toHaveBeenCalledTimes(1);
    },
  );

  it("AC-6: a clear rejection retries without a check", async () => {
    const inv = await invoiceWith({
      errorCode: "HTTP_400",
      responseJson: { xml: "<x/>" },
    });
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(await rows(inv.id)).toHaveLength(2);
  });

  it("AC-6: a first send makes no check call", async () => {
    const inv = await invoiceWith(null);
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("a preflight row after an unclear send does not hide it", async () => {
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    await db().insert(submissions).values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      invoiceId: inv.id,
      status: STATUS.FAILED,
      attemptCount: 0,
      errorMessage: "Organisation has no tax ID",
    });
    findSent.mockResolvedValue({ state: "found", externalId: "400000000125" });
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(findSent).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    // The confirmed row is the newest attempt, so the invoice page shows it
    // and the next click sends nothing blind.
    const [newest] = await db()
      .select()
      .from(submissions)
      .where(eq(submissions.invoiceId, inv.id))
      .orderBy(desc(submissions.createdAt))
      .limit(1);
    expect(newest.status).toBe(STATUS.CONFIRMED);
  });

  it("AC-7: two clicks at once make one check and at most one send", async () => {
    let releaseCheck!: () => void;
    const checkHeld = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    findSent.mockImplementation(async () => {
      await checkHeld;
      return { state: "not_found" };
    });
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    // Both clicks start together. The one that wins the claim holds the check
    // open, so exactly one of them must finish before the check is released.
    let settled = 0;
    const click = () =>
      submitInvoiceThroughPlugins(inv.id, org()).finally(() => settled++);
    const clicks = [click(), click()];
    await vi.waitFor(() => expect(settled).toBe(1), { timeout: 2_000 });
    releaseCheck();
    const [a, b] = await Promise.all(clicks);
    expect(findSent).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
    const codes = [a[0].errorCode, b[0].errorCode];
    expect(codes).toContain("SEND_IN_PROGRESS");
    expect(codes.filter(Boolean)).toHaveLength(1);
  });

  it("AC-8: a row pending for over 15 minutes counts as unclear", async () => {
    const inv = await invoiceWith(
      { status: STATUS.PENDING, attemptCount: 0 },
      20,
    );
    findSent.mockResolvedValue({ state: "found", externalId: "400000000126" });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(submit).not.toHaveBeenCalled();
  });

  it("AC-8: a stale pending row whose check fails stays unclear", async () => {
    const inv = await invoiceWith(
      { status: STATUS.PENDING, attemptCount: 0 },
      20,
    );
    findSent.mockResolvedValue({ state: "unknown" });
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { errorCode: "SEND_CHECK_FAILED" },
    ]);
    const [row] = await rows(inv.id);
    expect(row).toMatchObject({
      status: STATUS.FAILED,
      errorCode: "SEND_UNCLEAR",
      attemptCount: 1,
    });
  });

  it("AC-8: a newer pending row is refused as still sending", async () => {
    const inv = await invoiceWith(
      { status: STATUS.PENDING, attemptCount: 0 },
      5,
    );
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_IN_PROGRESS" },
    ]);
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("an already confirmed invoice is refused: nothing sent, no new row", async () => {
    const inv = await invoiceWith({
      status: STATUS.CONFIRMED,
      externalId: "400000000200",
    });
    // A newer failed row from another tab must not reopen the send.
    await db()
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: inv.id,
        status: STATUS.FAILED,
        attemptCount: 1,
        errorCode: "HTTP_400",
        responseJson: { xml: "<x/>" },
      });
    const before = await rows(inv.id);
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_ALREADY_CONFIRMED" },
    ]);
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(await rows(inv.id)).toHaveLength(before.length);
  });

  it("a confirmed invoice whose preflight would fail writes no row", async () => {
    const validate = vi
      .fn()
      .mockResolvedValue({ ok: false, errors: ["Organisation has no tax ID"] });
    getProviderMock.mockReturnValueOnce({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          validate,
          submit,
          findSent,
        },
      ],
    });
    const inv = await invoiceWith({
      status: STATUS.CONFIRMED,
      externalId: "400000000201",
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_ALREADY_CONFIRMED" },
    ]);
    expect(validate).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(await rows(inv.id)).toHaveLength(1);
  });

  it("another organisation's invoice is not found and not checked", async () => {
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    const results = await submitInvoiceThroughPlugins(inv.id, org(otherOrgId));
    expect(results).toMatchObject([{ ok: false, error: "Invoice not found" }]);
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    const [row] = await rows(inv.id);
    expect(row.status).toBe(STATUS.FAILED);
  });

  it("F-1: a send that stalls past 15 minutes cannot overwrite a confirmed one", async () => {
    const inv = await invoiceWith(null);
    let release!: (value: unknown) => void;
    submit.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const stalled = submitInvoiceThroughPlugins(inv.id, org());
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await db().execute(
      sql`update country_integration_submission set updated_at = now() - interval '20 minutes' where invoice_id = ${inv.id}`,
    );
    findSent.mockResolvedValue({ state: "not_found" });
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: true, externalId: "400000000099" },
    ]);
    release({ ok: false, errorCode: "HTTP_400", errorMessage: "late" });
    await stalled;
    const all = await rows(inv.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "400000000099",
      errorCode: null,
    });
    submit.mockClear();
    await submitInvoiceThroughPlugins(inv.id, org());
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a late answer",
      (release: (v: unknown) => void) =>
        release({ ok: true, externalId: "LATE" }),
    ],
    [
      "a late throw",
      (_r: (v: unknown) => void, fail: (e: Error) => void) =>
        fail(new Error("socket hang up")),
    ],
  ])(
    "(c) %s of a send another call took over writes no row, no activity, and answers taken over",
    async (_name, finish) => {
      const inv = await invoiceWith(null);
      let release!: (value: unknown) => void;
      let fail!: (error: Error) => void;
      submit.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            release = resolve;
            fail = reject;
          }),
      );
      const stalled = submitInvoiceThroughPlugins(inv.id, org());
      await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      // Another call renews the claim while this one is away.
      await db()
        .update(submissions)
        .set({ updatedAt: new Date(Date.now() + 1000) })
        .where(eq(submissions.invoiceId, inv.id));
      vi.mocked(recordActivity).mockClear();
      finish(release, fail);
      expect(await stalled).toMatchObject([
        { ok: false, errorCode: "SEND_IN_PROGRESS" },
      ]);
      const [row] = await rows(inv.id);
      expect(row).toMatchObject({
        status: STATUS.PENDING,
        externalId: null,
        errorMessage: null,
      });
      expect(recordActivity).not.toHaveBeenCalled();
    },
  );

  describe("F-4: the issuer and account stay on the row", () => {
    const ISSUER = { taxId: "123456789", country: "GR", account: "acct:1" };
    const issuerOf = async (id: string) =>
      ((await rows(id))[0].requestJson as { sentIssuer?: unknown } | null)
        ?.sentIssuer;
    /** The issuer on the row while the integration is called. */
    const seen: unknown[] = [];
    beforeEach(() => {
      seen.length = 0;
      integration.accountOf = () => "acct:1";
    });
    afterAll(() => {
      delete integration.accountOf;
    });

    it.each([
      ["a success", { ok: true, externalId: "400000000099" }],
      ["a refusal", { ok: false, errorCode: "HTTP_400", errorMessage: "no" }],
    ])(
      "it is stored when the attempt opens and kept after %s",
      async (_n, r) => {
        const inv = await invoiceWith(null);
        submit.mockImplementation(async () => {
          seen.push(await issuerOf(inv.id));
          return { ...r, requestPayload: { documentType: "2.1" } };
        });
        await submitInvoiceThroughPlugins(inv.id, org());
        expect(seen).toEqual([ISSUER]);
        expect(await issuerOf(inv.id)).toEqual(ISSUER);
      },
    );

    it("it is kept after a found send and on a reopened attempt", async () => {
      const stored = { sentIssuer: ISSUER };
      findSent.mockResolvedValue({ state: "found", externalId: "40000000001" });
      const found = await invoiceWith({
        errorCode: "SEND_UNCLEAR",
        requestJson: stored,
      });
      await submitInvoiceThroughPlugins(found.id, org());
      expect(await issuerOf(found.id)).toEqual(ISSUER);

      findSent.mockResolvedValue({ state: "not_found" });
      const reopened = await invoiceWith({
        errorCode: "SEND_UNCLEAR",
        requestJson: stored,
      });
      submit.mockImplementation(async () => {
        seen.push(await issuerOf(reopened.id));
        return { ok: true, externalId: "40000000002" };
      });
      await submitInvoiceThroughPlugins(reopened.id, org());
      expect(seen).toEqual([ISSUER]);
    });
  });

  it("F-4: a row that is no longer pending is never written, even with the same time stamp", async () => {
    const inv = await invoiceWith(null);
    let release!: (value: unknown) => void;
    submit.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const stalled = submitInvoiceThroughPlugins(inv.id, org());
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    await db()
      .update(submissions)
      .set({ status: STATUS.CONFIRMED, externalId: "400000000077" })
      .where(eq(submissions.invoiceId, inv.id));
    release({ ok: false, errorCode: "HTTP_400", errorMessage: "late" });
    await stalled;
    expect((await rows(inv.id))[0]).toMatchObject({
      status: STATUS.CONFIRMED,
      externalId: "400000000077",
    });
  });
});
