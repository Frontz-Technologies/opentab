import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  creditNotes,
  invoices,
  countryIntegrationSubmissions as submissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_REASON,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// An earlier send that is running or unclear is never sent again when the
// integration cannot look the document up, and a credit note has no lookup.
// The integration is a stub: nothing here calls a tax authority.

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

import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";
import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";

vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");

describe("an earlier send without a lookup is never sent again", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;
  let n = 0;
  const submit = vi.fn();
  const submitCreditNote = vi.fn();

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a-nolookup", countryCode: "GR" })
      .returning();
    orgId = org.id;
    const [contact] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    contactId = contact.id;
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "stub",
          label: "Stub",
          requiresCredentials: false,
          submit,
          submitCreditNote,
        },
      ],
    });
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(() => {
    submit.mockReset().mockResolvedValue({ ok: true, externalId: "X-1" });
    submitCreditNote
      .mockReset()
      .mockResolvedValue({ ok: true, externalId: "X-2" });
  });

  const db = () => dbHolder.current;
  const org = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });

  async function invoiceWith(row: Partial<typeof submissions.$inferInsert>) {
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
    await db()
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        invoiceId: inv.id,
        status: STATUS.FAILED,
        attemptCount: 1,
        ...row,
      });
    return inv;
  }

  async function creditNoteWith(row: Partial<typeof submissions.$inferInsert>) {
    const [cn] = await db()
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: `CN-${++n}`,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-04-25",
        contactName: "Client",
        reason: CREDIT_NOTE_REASON.RETURN,
      })
      .returning();
    await db()
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        creditNoteId: cn.id,
        status: STATUS.FAILED,
        attemptCount: 1,
        ...row,
      });
    return cn;
  }

  const rowsOf = (invoiceId: string) =>
    db().select().from(submissions).where(eq(submissions.invoiceId, invoiceId));

  it("an unclear invoice send is refused: no call, no new row", async () => {
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await rowsOf(inv.id)).toHaveLength(1);
  });

  it("a pending invoice send older than 15 minutes counts as unclear: refused", async () => {
    const inv = await invoiceWith({
      status: STATUS.PENDING,
      attemptCount: 0,
    });
    await db().execute(
      sql`update country_integration_submission set updated_at = now() - interval '20 minutes' where invoice_id = ${inv.id}`,
    );
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await rowsOf(inv.id)).toHaveLength(1);
  });

  it("a clear refusal by the authority may be sent again", async () => {
    const inv = await invoiceWith({
      errorCode: "E101",
      responseJson: { error: "bad" },
    });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(await rowsOf(inv.id)).toHaveLength(2);
  });

  it("an unclear credit note send is refused: no call, no new row", async () => {
    const cn = await creditNoteWith({ errorCode: "SEND_UNCLEAR" });
    const results = await submitCreditNoteThroughPlugins(cn.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
    const all = await db()
      .select()
      .from(submissions)
      .where(eq(submissions.creditNoteId, cn.id));
    expect(all).toHaveLength(1);
  });

  /** Adds a later attempt; the newest attempt decides. */
  async function laterAttempt(
    target: { invoiceId: string } | { creditNoteId: string },
    row: Partial<typeof submissions.$inferInsert>,
  ) {
    await db()
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "stub",
        ...target,
        status: STATUS.FAILED,
        attemptCount: 1,
        createdAt: new Date(Date.now() + 60_000),
        ...row,
      });
  }

  const refused = { errorCode: "E101", responseJson: { error: "bad" } };

  it("refused, then unclear, then a third call: the newest attempt decides (invoice)", async () => {
    const inv = await invoiceWith(refused);
    await laterAttempt({ invoiceId: inv.id }, { errorCode: "SEND_UNCLEAR" });
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await rowsOf(inv.id)).toHaveLength(2);
  });

  it("unclear, then refused, then a third call: it is sent (invoice)", async () => {
    const inv = await invoiceWith({ errorCode: "SEND_UNCLEAR" });
    await laterAttempt({ invoiceId: inv.id }, refused);
    const results = await submitInvoiceThroughPlugins(inv.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("refused, then unclear, then a third call: the newest attempt decides (credit note)", async () => {
    const cn = await creditNoteWith(refused);
    await laterAttempt({ creditNoteId: cn.id }, { errorCode: "SEND_UNCLEAR" });
    const results = await submitCreditNoteThroughPlugins(cn.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_NEEDS_CHECK" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
  });

  it("unclear, then refused, then a third call: it is sent (credit note)", async () => {
    const cn = await creditNoteWith({ errorCode: "SEND_UNCLEAR" });
    await laterAttempt({ creditNoteId: cn.id }, refused);
    const results = await submitCreditNoteThroughPlugins(cn.id, org());
    expect(results).toMatchObject([{ ok: true }]);
    expect(submitCreditNote).toHaveBeenCalledTimes(1);
  });

  it("a confirmed credit note is never sent again", async () => {
    const cn = await creditNoteWith({
      status: STATUS.CONFIRMED,
      externalId: "X-0",
    });
    const results = await submitCreditNoteThroughPlugins(cn.id, org());
    expect(results).toMatchObject([
      { ok: false, errorCode: "SEND_ALREADY_CONFIRMED" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
  });
});
