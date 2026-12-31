import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documents, organisations } from "@opentab/db/schema";
import { createOrg } from "./books/writer-fixtures";

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return holder.db;
  },
}));

vi.mock("@/lib/fx", async (original) => ({
  ...(await original<typeof import("@/lib/fx")>()),
  getFxRateWithFallback: vi.fn(
    async (_date: Date, from: string, to: string) => ({
      rate: from === to ? 1 : 1.1,
    }),
  ),
}));

import { createDraftInvoice } from "@/lib/invoicing/draft-invoices";
import { previewDraftInvoice } from "@/lib/invoicing/draft-resolve";
import { getFxRateWithFallback } from "@/lib/fx";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;
let contactId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  holder.db = db;
  orgId = await createOrg(db);
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Client" })
    .returning();
  contactId = c.id;
});
afterAll(async () => {
  await teardown();
});

/** 2 x 50.00 at 24%: 100.00 + 24.00 = 124.00. */
const input = {
  issueDate: "2026-12-20",
  currencyCode: "EUR",
  usesInclusiveTax: false,
  notes: "Thanks",
  terms: "",
  internalNotes: "",
  dueDate: "",
  items: [
    {
      sortOrder: 0,
      name: "Work",
      description: "",
      quantity: "2",
      unitPrice: "50.00",
      unit: "",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
};
const count = async () =>
  (await db.select().from(documents).where(eq(documents.orgId, orgId))).length;

describe("createDraftInvoice", () => {
  it("a draft document, the card gets id, no number and 124.00", async () => {
    const before = await count();
    const { invoice } = await createDraftInvoice(orgId, {
      ...input,
      contactId,
    });
    expect(invoice).toEqual({
      id: expect.any(String),
      invoiceNumber: null,
      total: "124.00",
    });
    expect(await count()).toBe(before + 1);
    const [doc] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice.id));
    expect(doc).toMatchObject({
      kind: "invoice",
      status: "draft",
      contactId,
      notes: "Thanks",
      exchangeRate: "1.00000000",
    });
  });

  it("a USD draft keeps the looked-up rate", async () => {
    const { invoice } = await createDraftInvoice(orgId, {
      ...input,
      contactId,
      currencyCode: "USD",
    });
    const [doc] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice.id));
    expect(doc).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "1.10000000",
    });
  });

  it("a rate looked up before the organisation currency changed is refused", async () => {
    vi.mocked(getFxRateWithFallback).mockImplementationOnce((async () => {
      await db
        .update(organisations)
        .set({ defaultCurrency: "GBP" })
        .where(eq(organisations.id, orgId));
      return { rate: 1.1 };
    }) as never);
    const before = await count();
    try {
      await expect(
        createDraftInvoice(orgId, {
          ...input,
          contactId,
          currencyCode: "USD",
        }),
      ).rejects.toThrow("currency changed");
      expect(await count()).toBe(before);
    } finally {
      await db
        .update(organisations)
        .set({ defaultCurrency: "EUR" })
        .where(eq(organisations.id, orgId));
    }
  });
});

describe("previewDraftInvoice", () => {
  it("says what the save would store: due date from the terms, rate and totals", async () => {
    const [c] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Terms", defaultPaymentTerms: 30 })
      .returning();
    const asked = { ...input, contactId: c.id, currencyCode: "USD" };
    const before = await count();

    const shown = await previewDraftInvoice(db as never, orgId, asked);
    expect(await count()).toBe(before);
    const { invoice } = await createDraftInvoice(orgId, asked);
    const [saved] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice.id));

    expect(shown).toMatchObject({
      currency: "USD",
      baseCurrency: "EUR",
      netTotal: "100.00",
      vatTotal: "24.00",
      total: "124.00",
    });
    expect(shown.dueDate).toBe(saved.dueDate);
    expect(Number(shown.exchangeRate)).toBe(Number(saved.exchangeRate));
  });
});
