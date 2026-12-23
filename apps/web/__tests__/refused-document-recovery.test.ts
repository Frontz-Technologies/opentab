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
  invoices,
  organisations,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// A document the tax authority was never sent, because its lines were refused
// before sending, is already Sent and numbered. The message tells the user to
// cancel it and create a new one: this proves both steps work, and that
// cancelling reaches no tax system.

const { dbHolder, getSessionMock, fetchMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fetchMock: vi.fn(),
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// A stand-in for the tax system: every call is recorded and answers nothing.
vi.mock("../lib/country/providers/gr/integrations/mydata/transport", () => ({
  mydataTransport: {
    host: {
      fetch: fetchMock,
      log: () => ({ warn: vi.fn(), time: () => vi.fn() }),
    },
    baseUrl: () => "https://mydata.test",
  },
}));

const creditNoteActions = await import("@/app/(app)/credit-notes/actions");
const invoiceActions = await import("@/app/(app)/invoices/actions");

let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;
let seq = 0;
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
      taxId: "123456789",
    },
  };
}

const refused = (ids: { invoiceId?: string; creditNoteId?: string }) =>
  db()
    .insert(countryIntegrationSubmissions)
    .values({
      orgId,
      countryCode: "GR",
      kind: "mydata",
      status: STATUS.FAILED,
      errorMessage: "vat:rate_not_supported",
      ...ids,
    });

async function seedInvoice() {
  const [row] = await db()
    .insert(invoices)
    .values({
      orgId,
      contactId,
      contactName: "Client",
      invoiceNumber: `INV-${++seq}`,
      issueDate: "2026-03-01",
      status: INVOICE_STATUS.SENT,
      total: "100.00",
      balance: "100.00",
      currencyCode: "EUR",
    })
    .returning();
  return row;
}

function creditForm(invoiceId: string) {
  const f = new FormData();
  const fields: Record<string, string> = {
    contactId,
    invoiceId,
    issueDate: "2026-03-12",
    currencyCode: "EUR",
    usesInclusiveTax: "false",
    contactName: "Client",
    reason: "correction",
    items: JSON.stringify([
      {
        sortOrder: 0,
        name: "Line",
        quantity: "1",
        unitPrice: "100.00",
        taxRate: "0.00",
        taxCategory: "standard",
      },
    ]),
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  fetchMock.mockReset();
  const [org] = await db()
    .insert(organisations)
    .values({ name: "T", slug: `refused-${++seq}`, countryCode: "GR" })
    .returning();
  orgId = org.id;
  const [contact] = await db()
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  contactId = contact.id;
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
});

describe("a refused document can be cancelled and made again", () => {
  it("credit note: cancel frees the credit, a new one for the same amount works", async () => {
    const invoice = await seedInvoice();
    const created = await creditNoteActions.createCreditNote(
      creditForm(invoice.id),
    );
    expect(created).toMatchObject({ success: true });
    const [note] = await db().select().from(creditNotes);
    await db()
      .update(creditNotes)
      .set({ status: CREDIT_NOTE_STATUS.SENT })
      .where(eq(creditNotes.id, note.id));
    await refused({ creditNoteId: note.id });

    expect(
      await creditNoteActions.createCreditNote(creditForm(invoice.id)),
    ).toMatchObject({ success: false });
    expect(await creditNoteActions.cancelCreditNote(note.id)).toEqual({
      success: true,
    });
    expect(
      await creditNoteActions.createCreditNote(creditForm(invoice.id)),
    ).toMatchObject({ success: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("invoice: a sent invoice with a refusal cancels without calling the tax system", async () => {
    const invoice = await seedInvoice();
    await refused({ invoiceId: invoice.id });
    expect(await invoiceActions.cancelInvoice(invoice.id)).toMatchObject({
      success: true,
    });
    const [row] = await db()
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoice.id));
    expect(row.status).toBe(INVOICE_STATUS.CANCELLED);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
