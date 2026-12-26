import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documents, invoices } from "@opentab/db/schema";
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
const count = async () => ({
  documents: (
    await db.select().from(documents).where(eq(documents.orgId, orgId))
  ).length,
  invoices: (await db.select().from(invoices).where(eq(invoices.orgId, orgId)))
    .length,
});

describe("createDraftInvoice and the switch", () => {
  it("off: the old table, and the screens get the old row", async () => {
    const before = await count();
    const { invoice } = await createDraftInvoice(orgId, {
      ...input,
      contactId,
    });
    expect(invoice.total).toBe("124.00");
    expect(await count()).toEqual({ ...before, invoices: before.invoices + 1 });
  });

  it("on: a draft document, the card gets id, no number and 124.00", async () => {
    const before = await count();
    const { invoice } = await createDraftInvoice(
      orgId,
      { ...input, contactId },
      ["invoice"],
    );
    expect(invoice).toEqual({
      id: expect.any(String),
      invoiceNumber: null,
      total: "124.00",
    });
    expect(await count()).toEqual({
      ...before,
      documents: before.documents + 1,
    });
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

  it("on: a USD draft keeps the looked-up rate", async () => {
    const { invoice } = await createDraftInvoice(
      orgId,
      { ...input, contactId, currencyCode: "USD" },
      ["invoice"],
    );
    const [doc] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, invoice.id));
    expect(doc).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "1.10000000",
    });
  });

  it("an empty switch list is the old table", async () => {
    const before = await count();
    await createDraftInvoice(orgId, { ...input, contactId }, []);
    expect((await count()).documents).toBe(before.documents);
  });
});
