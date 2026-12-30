import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// The old sale tables: deleted with their code right after the switch (#817).
vi.mock("@/lib/documents/read-kinds", async (load) => ({
  ...(await load<typeof import("@/lib/documents/read-kinds")>()),
  DOCUMENT_READ_KINDS: [],
}));
import { createTestDb } from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  organisations,
  contacts,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
} from "@opentab/db/schema";

// Guards against header-only imports: line items silently dropped by
// idempotency dedup. Commits a 2-line CSV through the real pipeline.

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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

// Commit reads the raw CSV from storage; stub it with a per-test buffer so
// row-shape tests skip a real upload.
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";

function rowsToCsv(rows: Record<string, string>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => row[h] ?? "").join(","));
  }
  return lines.join("\n");
}

async function commitFromRows(
  rows: Record<string, string>[],
  args: {
    entityKey: string;
    mapping: Record<string, string | null>;
    skippedByUser?: number[];
    autoCreateToggles?: Record<string, boolean>;
  },
) {
  fakeFileBuffer.current = Buffer.from(rowsToCsv(rows));
  return commitImport({
    entityKey: args.entityKey,
    // Valid uuid-v4-shaped importId — passes the action's input validator.
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: args.mapping,
    skippedByUser: args.skippedByUser ?? [],
    autoCreateToggles: args.autoCreateToggles ?? {},
  });
}

describe("commitImport line-item insertion", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let contactId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    const [org] = await ctx.db
      .insert(organisations)
      .values({
        name: "Test",
        slug: "t-import-items",
        countryCode: "GR",
      })
      .returning();
    orgId = org.id;

    const [c] = await ctx.db
      .insert(contacts)
      .values({ orgId, displayName: "Acme Co" })
      .returning();
    contactId = c.id;

    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });

  afterAll(async () => {
    await teardown();
  });

  it("invoice import: 2-row CSV lands 1 invoice + 2 invoice_items", async () => {
    const result = await commitFromRows(
      [
        {
          invoiceNumber: "INV-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          itemName: "Hours",
          quantity: "10",
          unitPrice: "10.00",
          taxRate: "0",
        },
        {
          invoiceNumber: "INV-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          itemName: "Setup fee",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
      ],
      {
        entityKey: "invoices",
        mapping: {
          invoiceNumber: "invoiceNumber",
          issueDate: "issueDate",
          contactName: "contactName",
          total: "total",
          itemName: "itemName",
          quantity: "quantity",
          unitPrice: "unitPrice",
          taxRate: "taxRate",
        },
      },
    );

    expect(result).toMatchObject({ success: true });
    // The second row's idempotency hash collides on invoiceNumber, so dedup
    // inserts 1 header; the post-pass then inserts 2 items keyed on it.
    const headers = await dbHolder.current
      .select()
      .from(invoices)
      .where(eq(invoices.invoiceNumber, "INV-2001"));
    expect(headers).toHaveLength(1);
    expect(headers[0].contactId).toBe(contactId);

    const items = await dbHolder.current
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, headers[0].id));
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.name).sort()).toEqual(["Hours", "Setup fee"]);
  });

  it("credit-note import: 2-row CSV lands 1 credit_note + 2 credit_note_items", async () => {
    const result = await commitFromRows(
      [
        {
          creditNoteNumber: "CN-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          reason: "return",
          itemName: "Refund line A",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
        {
          creditNoteNumber: "CN-2001",
          issueDate: "2026-04-25",
          contactName: "Acme Co",
          total: "100.00",
          reason: "return",
          itemName: "Refund line B",
          quantity: "1",
          unitPrice: "50.00",
          taxRate: "0",
        },
      ],
      {
        entityKey: "credit-notes",
        mapping: {
          creditNoteNumber: "creditNoteNumber",
          issueDate: "issueDate",
          contactName: "contactName",
          total: "total",
          reason: "reason",
          itemName: "itemName",
          quantity: "quantity",
          unitPrice: "unitPrice",
          taxRate: "taxRate",
        },
      },
    );

    expect(result).toMatchObject({ success: true });
    const headers = await dbHolder.current
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.creditNoteNumber, "CN-2001"));
    expect(headers).toHaveLength(1);

    const items = await dbHolder.current
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, headers[0].id));
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.name).sort()).toEqual([
      "Refund line A",
      "Refund line B",
    ]);
  });
});
