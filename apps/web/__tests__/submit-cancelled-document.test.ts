import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq, or } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
  countryIntegrationSubmissions as submissions,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// A cancelled or draft document is never sent or retried, even when its rates
// are fine and even when the cancel lands while a send is starting. The
// integration is a stub: nothing here calls a tax authority.

const { dbHolder, getProviderMock, contactHook } = vi.hoisted(() => ({
  contactHook: { run: async () => {} },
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
// The last read before the attempt opens: a place for a cancel to land.
vi.mock("@/lib/country/contact-location", () => ({
  loadContactLocation: async () => {
    await contactHook.run();
    return { countryCode: "DE", postalCode: null, city: null };
  },
}));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { submitInvoiceThroughPlugins } from "../lib/country/submit-invoice";
import { submitCreditNoteThroughPlugins } from "../lib/country/submit-credit-note";

describe("a cancelled or draft document is not sent", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;
  let n = 0;

  const submit = vi.fn();
  const submitCreditNote = vi.fn();
  const validate = vi.fn();
  const findSent = vi.fn();
  const db = () => dbHolder.current;
  const org = () => ({ id: orgId, taxId: "123456789", countryCode: "GR" });

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [o] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-cancelled-send", countryCode: "GR" })
      .returning();
    orgId = o.id;
    const [c] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    contactId = c.id;
    getProviderMock.mockReturnValue({
      code: "GR",
      integrations: [
        {
          kind: "mydata",
          label: "myDATA stub",
          requiresCredentials: false,
          validate,
          submit,
          submitCreditNote,
          findSent,
        },
      ],
    });
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(() => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    contactHook.run = async () => {};
    submit.mockReset().mockResolvedValue({ ok: true, externalId: "4000001" });
    submitCreditNote
      .mockReset()
      .mockResolvedValue({ ok: true, externalId: "4000002" });
    validate.mockReset().mockResolvedValue({ ok: true });
    findSent.mockReset().mockResolvedValue({ state: "not_found" });
  });

  async function invoice(status: number) {
    const [inv] = await db()
      .insert(invoices)
      .values({
        orgId,
        contactId,
        invoiceNumber: `INV-${++n}`,
        issueDate: "2026-04-25",
        contactName: "Client",
        status,
      })
      .returning();
    return inv;
  }
  async function creditNote(status: number) {
    const [cn] = await db()
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        creditNoteNumber: `CN-${++n}`,
        issueDate: "2026-04-25",
        contactName: "Client",
        reason: "correction",
        status,
      })
      .returning();
    return cn;
  }
  const rows = (documentId: string) =>
    db()
      .select()
      .from(submissions)
      .where(
        or(
          eq(submissions.invoiceId, documentId),
          eq(submissions.creditNoteId, documentId),
        ),
      );
  const cancel = (id: string) =>
    db()
      .update(invoices)
      .set({ status: INVOICE_STATUS.CANCELLED })
      .where(eq(invoices.id, id));

  it.each([
    ["cancelled", INVOICE_STATUS.CANCELLED],
    ["draft", INVOICE_STATUS.DRAFT],
  ])("refuses a %s invoice before any check or request", async (_n, status) => {
    const inv = await invoice(status);
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_SENDABLE" },
    ]);
    expect(validate).not.toHaveBeenCalled();
    expect(findSent).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(await rows(inv.id)).toHaveLength(0);
  });

  it.each([
    ["cancelled", CREDIT_NOTE_STATUS.CANCELLED],
    ["draft", CREDIT_NOTE_STATUS.DRAFT],
  ])("refuses a %s credit note before any request", async (_n, status) => {
    const cn = await creditNote(status);
    expect(await submitCreditNoteThroughPlugins(cn.id, org())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_SENDABLE" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
    expect(await rows(cn.id)).toHaveLength(0);
  });

  it("a cancel that lands before a credit note's attempt opens sends nothing", async () => {
    const cn = await creditNote(CREDIT_NOTE_STATUS.SENT);
    contactHook.run = async () => {
      await db()
        .update(creditNotes)
        .set({ status: CREDIT_NOTE_STATUS.CANCELLED })
        .where(eq(creditNotes.id, cn.id));
    };
    expect(await submitCreditNoteThroughPlugins(cn.id, org())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_SENDABLE" },
    ]);
    expect(submitCreditNote).not.toHaveBeenCalled();
    expect(await rows(cn.id)).toHaveLength(0);
  });

  it("still sends a sent invoice", async () => {
    const inv = await invoice(INVOICE_STATUS.SENT);
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: true },
    ]);
  });

  it("a cancel that lands before the attempt opens sends nothing", async () => {
    const inv = await invoice(INVOICE_STATUS.SENT);
    validate.mockImplementation(async () => {
      await cancel(inv.id);
      return { ok: true };
    });
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_SENDABLE" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await rows(inv.id)).toHaveLength(0);
  });

  it("a cancel during the check of an unclear send sends nothing and keeps it unclear", async () => {
    const inv = await invoice(INVOICE_STATUS.SENT);
    await db()
      .insert(submissions)
      .values({
        orgId,
        countryCode: "GR",
        kind: "mydata",
        invoiceId: inv.id,
        status: 4,
        attemptCount: 1,
        errorCode: "SEND_UNCLEAR",
        requestJson: { sentIssuer: { taxId: org().taxId, country: "GR" } },
      });
    findSent.mockImplementation(async () => {
      await cancel(inv.id);
      return { state: "not_found" };
    });
    expect(await submitInvoiceThroughPlugins(inv.id, org())).toMatchObject([
      { ok: false, errorCode: "DOCUMENT_NOT_SENDABLE" },
    ]);
    expect(submit).not.toHaveBeenCalled();
    expect(await rows(inv.id)).toMatchObject([
      { status: 4, errorCode: "SEND_UNCLEAR" },
    ]);
  });
});
