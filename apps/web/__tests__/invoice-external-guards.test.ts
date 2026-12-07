import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  contacts,
  countryIntegrationSubmissions,
  creditNotes,
  invoiceSequences,
  invoices,
  organisations,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// An invoice with origin = "external" is a read-only copy of a document that
// was issued in another system. Nothing in the app may number, publish, send,
// email, edit, delete, cancel, submit or print it, or issue a credit note on
// it. The only action that stays is recording that it was paid.

const { dbHolder, getSessionMock, providerMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  providerMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
// If a guard is missing the code reaches the country provider: fail loudly.
vi.mock("@/lib/country", async (orig) => ({
  ...(await orig<typeof import("@/lib/country")>()),
  getCountryProvider: providerMock,
}));
vi.mock("@/lib/invoicing/pdf", () => ({
  generatePdfFromHtml: vi.fn(async () => Buffer.from("pdf")),
}));

const invoiceActions = await import("@/app/(app)/invoices/actions");
const integrationActions =
  await import("@/app/(app)/invoices/integration-actions");
const creditNoteActions = await import("@/app/(app)/credit-notes/actions");
const { cancelInvoiceOnPlugins } = await import("@/lib/country/submit-invoice");
const { assignInvoiceNumberIfMissing } =
  await import("@/lib/invoicing/assign-invoice-number");
const { renderInvoicePdf } = await import("@/lib/invoicing");
const { generateInvoiceEmail } = await import("@/lib/invoicing/email");

let teardown: () => Promise<void>;
let orgId: string;
let otherOrgId: string;
let contactId: string;

const db = () => dbHolder.current;

function session(org: string) {
  return {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role: "owner",
    org: {
      id: org,
      name: "Org",
      slug: "org",
      countryCode: "GR",
      defaultCurrency: "EUR",
      fiscalYearStart: 1,
      taxId: null,
      taxAuthority: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      postalCode: null,
      region: null,
      phone: null,
      setupCompletedSteps: [],
      isDemo: false,
    },
  };
}

async function seedInvoice(
  org: string,
  status: number,
  values: Partial<typeof invoices.$inferInsert> = {},
) {
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Client" })
    .returning();
  contactId = contact.id;
  const [row] = await db()
    .insert(invoices)
    .values({
      orgId: org,
      contactId: contact.id,
      status,
      issueDate: "2026-03-10",
      contactName: "Client",
      total: "124.00",
      balance: "124.00",
      ...values,
    })
    .returning();
  return row;
}

let seq = 0;
const external = (
  status: number,
  invoiceNumber: string | null = `A ${++seq}`,
) => seedInvoice(orgId, status, { origin: "external", invoiceNumber });

const reload = async (id: string) =>
  (await db().select().from(invoices).where(eq(invoices.id, id)))[0];
const sequences = () =>
  db().select().from(invoiceSequences).where(eq(invoiceSequences.orgId, orgId));
const submissions = () =>
  db()
    .select()
    .from(countryIntegrationSubmissions)
    .where(eq(countryIntegrationSubmissions.orgId, orgId));

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
  const [a] = await ctx.db
    .insert(organisations)
    .values({ name: "A", slug: "ext-guard-a", countryCode: "GR" })
    .returning();
  const [b] = await ctx.db
    .insert(organisations)
    .values({ name: "B", slug: "ext-guard-b", countryCode: "GR" })
    .returning();
  orgId = a.id;
  otherOrgId = b.id;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  // A fresh organisation per test: numbers and sequences start empty.
  const [org] = await db()
    .insert(organisations)
    .values({ name: "T", slug: `ext-guard-${++seq}`, countryCode: "GR" })
    .returning();
  orgId = org.id;
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
  providerMock.mockReset();
  providerMock.mockImplementation(() => {
    throw new Error("country provider reached");
  });
});

describe("invoice actions refuse an external invoice", () => {
  it("lists every exported action, so a new one is decided here", () => {
    expect(Object.keys(invoiceActions).sort()).toEqual([
      "cancelInvoice",
      "createInvoice",
      "deleteInvoice",
      "markAsPaid",
      "publishInvoice",
      "sendInvoice",
      "updateInvoice",
    ]);
  });

  it.each([
    ["publishInvoice", INVOICE_STATUS.DRAFT],
    ["sendInvoice", INVOICE_STATUS.DRAFT],
    ["sendInvoice", INVOICE_STATUS.PUBLISHED],
    ["cancelInvoice", INVOICE_STATUS.SENT],
    ["cancelInvoice", INVOICE_STATUS.PARTIAL],
    ["deleteInvoice", INVOICE_STATUS.DRAFT],
  ] as const)(
    "%s on an external invoice in status %i changes nothing",
    async (name, status) => {
      const inv = await external(status, null);
      const result = (await invoiceActions[name](inv.id)) as {
        success: boolean;
        error: string;
      };
      expect(result).toEqual({ success: false, error: "external_invoice" });

      const after = await reload(inv.id);
      expect(after).toMatchObject({
        status,
        invoiceNumber: null,
        sentAt: null,
        origin: "external",
      });
      expect(await sequences()).toHaveLength(0);
      expect(await submissions()).toHaveLength(0);
    },
  );

  it("updateInvoice on an external draft changes nothing", async () => {
    const inv = await external(INVOICE_STATUS.DRAFT, null);
    const form = new FormData();
    form.set("contactName", "Changed");
    const result = (await invoiceActions.updateInvoice(inv.id, form)) as {
      success: boolean;
      error: { _: string[] };
    };
    expect(result).toEqual({
      success: false,
      error: { _: ["external_invoice"] },
    });
    expect((await reload(inv.id)).contactName).toBe("Client");
  });

  it("markAsPaid is still allowed: payment tracking is local", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    const result = await invoiceActions.markAsPaid(inv.id);
    expect(result.success).toBe(true);
    expect(await reload(inv.id)).toMatchObject({
      status: INVOICE_STATUS.PAID,
      invoiceNumber: inv.invoiceNumber,
    });
  });

  it("an invoice issued here is unaffected: it can still be cancelled", async () => {
    const mine = await seedInvoice(orgId, INVOICE_STATUS.SENT, {
      invoiceNumber: "INV-0001",
    });
    providerMock.mockReturnValue({ code: "GR", integrations: [] });
    const result = await invoiceActions.cancelInvoice(mine.id);
    expect(result.success).toBe(true);
    expect((await reload(mine.id)).status).toBe(INVOICE_STATUS.CANCELLED);
  });
});

describe("integration actions and plugins never reach the tax authority for an external invoice", () => {
  it("cancelling on the plugins returns EXTERNAL_INVOICE before any provider is used", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    const results = await cancelInvoiceOnPlugins(inv.id, {
      id: orgId,
      taxId: null,
      countryCode: "GR",
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      ok: false,
      errorCode: "EXTERNAL_INVOICE",
    });
    expect(providerMock).not.toHaveBeenCalled();
  });

  it("the cancel action on the integration page is refused", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    const result = await integrationActions.cancelIntegrationSubmission(inv.id);
    expect(result).toMatchObject({
      success: false,
      errorCode: "EXTERNAL_INVOICE",
    });
    expect(providerMock).not.toHaveBeenCalled();
  });

  it("another organisation's external invoice is not looked at by the guard", async () => {
    const theirs = await seedInvoice(otherOrgId, INVOICE_STATUS.SENT, {
      origin: "external",
    });
    providerMock.mockReturnValue({ code: "GR", integrations: [] });
    const results = await cancelInvoiceOnPlugins(theirs.id, {
      id: orgId,
      taxId: null,
      countryCode: "GR",
    });
    // Not found in this org: nothing to refuse, nothing to cancel.
    expect(results).toEqual([]);
  });
});

describe("numbering, PDF and email", () => {
  it("never gives an external invoice a number, even when it has none", async () => {
    const inv = await external(INVOICE_STATUS.SENT, null);
    await expect(assignInvoiceNumberIfMissing(inv.id, orgId)).rejects.toThrow(
      "external_invoice",
    );
    expect((await reload(inv.id)).invoiceNumber).toBeNull();
    const seq = await sequences();
    expect(seq.every((s) => s.nextNumber === 1)).toBe(true);
  });

  it("still numbers an invoice issued here", async () => {
    const mine = await seedInvoice(orgId, INVOICE_STATUS.DRAFT);
    const number = await assignInvoiceNumberIfMissing(mine.id, orgId);
    expect(number).toMatch(/\d/);
  });

  it("renders no PDF for an external invoice", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    expect(await renderInvoicePdf(orgId, inv.id)).toBeNull();
    expect(providerMock).not.toHaveBeenCalled();
  });

  it("writes no email for an external invoice", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    await expect(generateInvoiceEmail(inv, "Org")).rejects.toThrow(
      "external_invoice",
    );
  });
});

describe("credit notes on an external invoice", () => {
  function creditNoteForm(invoiceId: string, contact: string) {
    const form = new FormData();
    form.set("contactId", contact);
    form.set("invoiceId", invoiceId);
    form.set("issueDate", "2026-04-01");
    form.set("contactName", "Client");
    form.set("reason", "correction");
    form.set(
      "items",
      JSON.stringify([
        {
          sortOrder: 0,
          name: "Line",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "24.00",
        },
      ]),
    );
    return form;
  }
  const creditNoteRows = () =>
    db().select().from(creditNotes).where(eq(creditNotes.orgId, orgId));

  it("is refused on create, and nothing is stored", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    const result = (await creditNoteActions.createCreditNote(
      creditNoteForm(inv.id, contactId),
    )) as { success: boolean; error: { _: string[] } };
    expect(result).toEqual({
      success: false,
      error: { _: ["external_invoice"] },
    });
    expect(await creditNoteRows()).toHaveLength(0);
  });

  it("is refused on update of an existing credit note that points at it", async () => {
    const inv = await external(INVOICE_STATUS.SENT);
    const mine = await seedInvoice(orgId, INVOICE_STATUS.SENT, {
      invoiceNumber: "INV-0002",
    });
    providerMock.mockReturnValue({ code: "GR", integrations: [] });
    const created = (await creditNoteActions.createCreditNote(
      creditNoteForm(mine.id, contactId),
    )) as { success: boolean; id?: string };
    expect(created.success).toBe(true);
    const [note] = await creditNoteRows();

    const result = (await creditNoteActions.updateCreditNote(
      note.id,
      creditNoteForm(inv.id, contactId),
    )) as { success: boolean; error: { _: string[] } };
    expect(result.error._).toEqual(["external_invoice"]);
    expect((await creditNoteRows())[0].invoiceId).toBe(mine.id);
  });
});
