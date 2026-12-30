import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  creditNotes,
} from "@opentab/db/schema";
import { getRevenue, getOutputVat } from "@/lib/reports/queries";

// Importer writes header tax_amount = 0; the lines carry the VAT. Reports read
// the header, so the commit must set it from the lines or revenue would include
// imported VAT.

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../app/(app)/import/[entity]/actions";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

const csv = (rows: Record<string, string>[]) =>
  [
    Object.keys(rows[0]).join(","),
    ...rows.map((r) => Object.values(r).join(",")),
  ].join("\n");

const commit = (
  rows: Record<string, string>[],
  entityKey: string,
  mapping: Record<string, string>,
) => {
  fakeFileBuffer.current = Buffer.from(csv(rows));
  return commitImport({
    entityKey,
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping,
    skippedByUser: [],
    autoCreateToggles: {},
  });
};

describe("imported invoices and credit notes carry their VAT in the header", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  const start = new Date("2026-04-01T00:00:00Z");
  const end = new Date("2026-04-30T00:00:00Z");

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    const [org, other] = await db
      .insert(organisations)
      .values([
        {
          name: "T",
          slug: "t-hdr-tax",
          countryCode: "GR",
          vatRegistered: true,
        },
        { name: "O", slug: "o-hdr-tax", countryCode: "GR" },
      ])
      .returning();
    orgId = org.id;
    otherOrgId = other.id;
    const [, otherContact] = await db
      .insert(contacts)
      .values([
        { orgId, displayName: "Acme Co" },
        { orgId: otherOrgId, displayName: "Acme Co" },
      ])
      .returning();
    // Same number as the imported invoice, in another organisation.
    await db.insert(invoices).values({
      orgId: otherOrgId,
      contactId: otherContact.id,
      contactName: "Acme Co",
      invoiceNumber: "INV-3001",
      issueDate: "2026-04-25",
      status: 2,
      subtotal: "174.00",
      taxAmount: "0.00",
      total: "174.00",
      balance: "174.00",
    });
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("invoice: header tax and subtotal come from the lines", async () => {
    // Line 1: 100.00 at 24% (VAT 24.00). Line 2: 50.00 at 0%. Total 174.00.
    const row = (name: string, price: string, rate: string) => ({
      invoiceNumber: "INV-3001",
      issueDate: "2026-04-25",
      contactName: "Acme Co",
      total: "174.00",
      itemName: name,
      quantity: "1",
      unitPrice: price,
      taxRate: rate,
    });
    const mapping = Object.fromEntries(
      Object.keys(row("a", "1", "0")).map((k) => [k, k]),
    );
    const result = await commit(
      [row("Work", "100.00", "24"), row("Fee", "50.00", "0")],
      "invoices",
      mapping,
    );
    expect(result).toMatchObject({ success: true });

    const [h] = await db
      .select()
      .from(invoices)
      .where(
        and(eq(invoices.invoiceNumber, "INV-3001"), eq(invoices.orgId, orgId)),
      );
    expect(h.taxAmount).toBe("24.00");
    expect(h.subtotal).toBe("150.00");
    expect(h.total).toBe("174.00");

    // Revenue (header) and the VAT report (lines) agree on the net base.
    const rev = await getRevenue(orgId, start, end, db);
    expect(rev.total).toBe(150);
    const vat = await getOutputVat(orgId, start, end, db);
    expect(vat.reduce((s, r) => s + r.taxableBase, 0)).toBe(150);
    expect(vat.reduce((s, r) => s + r.vatAmount, 0)).toBe(24);
  });

  it("credit note: header tax and subtotal come from the lines", async () => {
    const row = (name: string, price: string, rate: string) => ({
      creditNoteNumber: "CN-3001",
      issueDate: "2026-04-26",
      contactName: "Acme Co",
      total: "62.00",
      reason: "return",
      itemName: name,
      quantity: "1",
      unitPrice: price,
      taxRate: rate,
    });
    const mapping = Object.fromEntries(
      Object.keys(row("a", "1", "0")).map((k) => [k, k]),
    );
    await commit([row("Refund", "50.00", "24")], "credit-notes", mapping);
    const [h] = await db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "CN-3001"));
    expect(h.taxAmount).toBe("12.00");
    expect(h.subtotal).toBe("50.00");
  });

  it("leaves another organisation's invoice with the same number alone", async () => {
    const [h] = await db
      .select()
      .from(invoices)
      .where(eq(invoices.orgId, otherOrgId));
    expect(h.taxAmount).toBe("0.00");
    expect(h.subtotal).toBe("174.00");
  });
});
