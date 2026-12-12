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
  creditNotes,
  invoices,
  organisations,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "@opentab/db/schema";

// A credit note must match its invoice (client, currency) and the published
// and sent credit on the invoice, plus this one, may not pass the invoice total.

const { dbHolder, getSessionMock, submitMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  submitMock: vi.fn(),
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
// Nothing here may reach a tax system.
vi.mock("@/lib/country/submit-credit-note", () => ({
  submitCreditNoteThroughPlugins: submitMock,
}));

const actions = await import("@/app/(app)/credit-notes/actions");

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
      taxId: null,
    },
  };
}

async function seedContact(org = orgId) {
  const [c] = await db()
    .insert(contacts)
    .values({ orgId: org, displayName: "Client" })
    .returning();
  return c;
}

async function seedInvoice(total: string, over: Record<string, unknown> = {}) {
  const [row] = await db()
    .insert(invoices)
    .values({
      orgId,
      contactId,
      contactName: "Client",
      invoiceNumber: `INV-${++seq}`,
      issueDate: "2026-03-01",
      status: INVOICE_STATUS.SENT,
      total,
      balance: total,
      currencyCode: "EUR",
      ...over,
    })
    .returning();
  return row;
}

async function seedCredit(
  invoiceId: string,
  status: number,
  total: string,
  over: Record<string, unknown> = {},
) {
  const [row] = await db()
    .insert(creditNotes)
    .values({
      orgId,
      contactId,
      invoiceId,
      status,
      issueDate: "2026-03-10",
      contactName: "Client",
      reason: "correction",
      total,
      currencyCode: "EUR",
      ...over,
    })
    .returning();
  return row;
}

function form(
  invoiceId: string,
  amount: string,
  over: Record<string, string> = {},
) {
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
        unitPrice: amount,
        taxRate: "0.00",
        taxCategory: "standard",
      },
    ]),
    ...over,
  };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const reload = async (id: string) =>
  (await db().select().from(creditNotes).where(eq(creditNotes.id, id)))[0];

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  const [org] = await db()
    .insert(organisations)
    .values({ name: "T", slug: `cn-check-${++seq}`, countryCode: "GR" })
    .returning();
  orgId = org.id;
  contactId = (await seedContact()).id;
  getSessionMock.mockReset();
  getSessionMock.mockResolvedValue(session(orgId));
  submitMock.mockReset();
});

const exceeds = (remaining: string) => ({
  success: false,
  error: { _: ["CREDIT_EXCEEDS_INVOICE"], remaining: [remaining] },
});

describe("createCreditNote", () => {
  it("accepts a credit exactly at the invoice total", async () => {
    const inv = await seedInvoice("100.00");
    expect(
      await actions.createCreditNote(form(inv.id, "100.00")),
    ).toMatchObject({ success: true });
  });

  it("refuses one cent over, and reports what is left", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.PUBLISHED, "60.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.SENT, "39.99");
    expect(await actions.createCreditNote(form(inv.id, "0.02"))).toEqual(
      exceeds("0.01"),
    );
    expect(await actions.createCreditNote(form(inv.id, "0.01"))).toMatchObject({
      success: true,
    });
  });

  it("ignores drafts and cancelled credit notes", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.CANCELLED, "100.00");
    expect(
      await actions.createCreditNote(form(inv.id, "100.00")),
    ).toMatchObject({ success: true });
  });

  it("counts a credit note issued in another system", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.SENT, "70.00", {
      origin: "external",
    });
    expect(await actions.createCreditNote(form(inv.id, "40.00"))).toEqual(
      exceeds("30.00"),
    );
  });

  it("does not count credit in another currency", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.PUBLISHED, "90.00", {
      currencyCode: "USD",
    });
    expect(
      await actions.createCreditNote(form(inv.id, "100.00")),
    ).toMatchObject({ success: true });
  });

  it("refuses another client", async () => {
    const inv = await seedInvoice("100.00");
    const other = await seedContact();
    expect(
      await actions.createCreditNote(
        form(inv.id, "10.00", { contactId: other.id }),
      ),
    ).toEqual({
      success: false,
      error: { _: ["CREDIT_CLIENT_MISMATCH"] },
    });
  });

  it("refuses another currency", async () => {
    const inv = await seedInvoice("100.00");
    expect(
      await actions.createCreditNote(
        form(inv.id, "10.00", { currencyCode: "USD" }),
      ),
    ).toEqual({
      success: false,
      error: { _: ["CREDIT_CURRENCY_MISMATCH"] },
    });
  });

  it("does not count another organisation's credit notes", async () => {
    const inv = await seedInvoice("100.00");
    const [other] = await db()
      .insert(organisations)
      .values({ name: "O", slug: `cn-check-o-${++seq}`, countryCode: "GR" })
      .returning();
    const otherContact = await seedContact(other.id);
    await db().insert(creditNotes).values({
      orgId: other.id,
      contactId: otherContact.id,
      invoiceId: inv.id,
      status: CREDIT_NOTE_STATUS.PUBLISHED,
      issueDate: "2026-03-10",
      contactName: "Client",
      reason: "correction",
      total: "100.00",
    });
    expect(
      await actions.createCreditNote(form(inv.id, "100.00")),
    ).toMatchObject({ success: true });
  });
});

describe("updateCreditNote", () => {
  it("refuses an edit that passes the cap and keeps the old amount", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.PUBLISHED, "80.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "10.00");
    expect(
      await actions.updateCreditNote(draft.id, form(inv.id, "30.00")),
    ).toEqual(exceeds("20.00"));
    expect((await reload(draft.id)).total).toBe("10.00");
    expect(
      await actions.updateCreditNote(draft.id, form(inv.id, "20.00")),
    ).toMatchObject({ success: true });
  });

  it("refuses another client or currency", async () => {
    const inv = await seedInvoice("100.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "10.00");
    const other = await seedContact();
    expect(
      await actions.updateCreditNote(
        draft.id,
        form(inv.id, "10.00", { contactId: other.id }),
      ),
    ).toMatchObject({ error: { _: ["CREDIT_CLIENT_MISMATCH"] } });
    expect(
      await actions.updateCreditNote(
        draft.id,
        form(inv.id, "10.00", { currencyCode: "USD" }),
      ),
    ).toMatchObject({ error: { _: ["CREDIT_CURRENCY_MISMATCH"] } });
  });

  it("does not overwrite a note that was published after it was read", async () => {
    const inv = await seedInvoice("100.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "10.00");
    // Tab B publishes between tab A's read and write: its UPDATE sees a
    // published row, so the draft-only WHERE matches nothing.
    const real = db().transaction.bind(db());
    const spy = vi
      .spyOn(db(), "transaction")
      .mockImplementationOnce(async (fn: Parameters<typeof real>[0]) => {
        await db()
          .update(creditNotes)
          .set({ status: CREDIT_NOTE_STATUS.PUBLISHED })
          .where(eq(creditNotes.id, draft.id));
        return real(fn);
      });
    const result = await actions.updateCreditNote(
      draft.id,
      form(inv.id, "50.00"),
    );
    spy.mockRestore();
    expect(result).toEqual({
      success: false,
      error: { _: ["CREDIT_NOTE_CHANGED"] },
    });
    expect((await reload(draft.id)).total).toBe("10.00");
  });
});

describe("publishCreditNote", () => {
  it("refuses a draft that no longer fits and leaves it a draft", async () => {
    const inv = await seedInvoice("100.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "50.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.PUBLISHED, "60.00");
    expect(await actions.publishCreditNote(draft.id)).toEqual({
      success: false,
      error: "CREDIT_EXCEEDS_INVOICE",
      remaining: "40.00",
    });
    expect(await reload(draft.id)).toMatchObject({
      status: CREDIT_NOTE_STATUS.DRAFT,
      creditNoteNumber: null,
    });
  });

  it("refuses a draft whose client differs from its invoice", async () => {
    const inv = await seedInvoice("100.00");
    const other = await seedContact();
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "10.00", {
      contactId: other.id,
    });
    expect(await actions.publishCreditNote(draft.id)).toMatchObject({
      success: false,
      error: "CREDIT_CLIENT_MISMATCH",
    });
  });

  it("publishes a draft that fits exactly", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.PUBLISHED, "60.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "40.00");
    expect(await actions.publishCreditNote(draft.id)).toEqual({
      success: true,
    });
    expect((await reload(draft.id)).status).toBe(CREDIT_NOTE_STATUS.PUBLISHED);
  });

  it("lets only one of two concurrent publishes through", async () => {
    const inv = await seedInvoice("100.00");
    const a = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "70.00");
    const b = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "70.00");
    const results = await Promise.all([
      actions.publishCreditNote(a.id),
      actions.publishCreditNote(b.id),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toEqual([
      { success: false, error: "CREDIT_EXCEEDS_INVOICE", remaining: "30.00" },
    ]);
  });

  it("refuses a note that another tab cancelled after it was read", async () => {
    const inv = await seedInvoice("100.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "10.00");
    const real = db().transaction.bind(db());
    const spy = vi
      .spyOn(db(), "transaction")
      .mockImplementationOnce(async (fn: Parameters<typeof real>[0]) => {
        await db()
          .update(creditNotes)
          .set({ status: CREDIT_NOTE_STATUS.CANCELLED })
          .where(eq(creditNotes.id, draft.id));
        return real(fn);
      });
    const result = await actions.publishCreditNote(draft.id);
    spy.mockRestore();
    expect(result).toMatchObject({
      success: false,
      error: "CREDIT_NOTE_CHANGED",
    });
    expect((await reload(draft.id)).status).toBe(CREDIT_NOTE_STATUS.CANCELLED);
  });
});

describe("sendCreditNote", () => {
  it("refuses an over-cap send and never submits to a tax system", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.SENT, "80.00");
    const draft = await seedCredit(inv.id, CREDIT_NOTE_STATUS.DRAFT, "30.00");
    expect(await actions.sendCreditNote(draft.id)).toEqual({
      success: false,
      error: "CREDIT_EXCEEDS_INVOICE",
      remaining: "20.00",
    });
    expect(submitMock).not.toHaveBeenCalled();
    expect((await reload(draft.id)).status).toBe(CREDIT_NOTE_STATUS.DRAFT);
  });

  it("does not count a published note twice when it is sent", async () => {
    const inv = await seedInvoice("100.00");
    const published = await seedCredit(
      inv.id,
      CREDIT_NOTE_STATUS.PUBLISHED,
      "100.00",
    );
    expect(await actions.sendCreditNote(published.id)).toEqual({
      success: true,
    });
    expect((await reload(published.id)).status).toBe(CREDIT_NOTE_STATUS.SENT);
    expect(submitMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a published note that already overshoots", async () => {
    const inv = await seedInvoice("100.00");
    await seedCredit(inv.id, CREDIT_NOTE_STATUS.SENT, "80.00");
    const published = await seedCredit(
      inv.id,
      CREDIT_NOTE_STATUS.PUBLISHED,
      "50.00",
    );
    expect(await actions.sendCreditNote(published.id)).toMatchObject({
      success: false,
      error: "CREDIT_EXCEEDS_INVOICE",
    });
    expect(submitMock).not.toHaveBeenCalled();
    expect((await reload(published.id)).status).toBe(
      CREDIT_NOTE_STATUS.PUBLISHED,
    );
  });

  it("leaves a credit note without an invoice alone", async () => {
    const [cn] = await db()
      .insert(creditNotes)
      .values({
        orgId,
        contactId,
        status: CREDIT_NOTE_STATUS.DRAFT,
        issueDate: "2026-03-10",
        contactName: "Client",
        reason: "correction",
        total: "999.00",
      })
      .returning();
    expect(await actions.sendCreditNote(cn.id)).toEqual({ success: true });
  });
});
