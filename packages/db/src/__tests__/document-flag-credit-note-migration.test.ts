import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  users,
  organisations,
  contacts,
  creditNotes,
  invoices,
  expenses,
  inboundDocuments,
  documentFlags,
  INBOUND_DOCUMENT_STATUS,
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
} from "../schema/index";

const migrationFile = () => {
  const dir = join(__dirname, "..", "..", "migrations");
  const name = readdirSync(dir).find((f) =>
    f.endsWith("_document_flag_credit_note.sql"),
  );
  if (!name) throw new Error("document flag credit note migration not found");
  return join(dir, name);
};

const statements = () =>
  readFileSync(migrationFile(), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const runMigration = async (db: TestDatabase) => {
  for (const stmt of statements()) {
    await db.execute(sql.raw(stmt));
  }
};

describe("document flag credit note migration", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgId: string;
  const ids: Record<string, string> = {};

  const seedDoc = async (
    kind: "credit_note" | "invoice",
    ref: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind,
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: ref,
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
        ...over,
      })
      .returning();
    return row!;
  };

  // Raw SQL: the table has no credit_note_id column until the migration runs.
  const seedFlag = async (
    kind: string,
    status: string,
    inboundDocumentId: string,
    over: { invoiceId?: string; expenseId?: string } = {},
  ) => {
    await db.execute(sql`
      INSERT INTO document_flag (org_id, kind, status, inbound_document_id, invoice_id, expense_id)
      VALUES (
        ${orgId},
        ${kind},
        ${status},
        ${inboundDocumentId},
        ${over.invoiceId ?? null},
        ${over.expenseId ?? null}
      )
    `);
  };

  const flagsOf = (inboundDocumentId: string) =>
    db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, inboundDocumentId));

  beforeAll(async () => {
    const result = await createTestDb();
    db = result.db;
    teardown = result.teardown;

    await db.insert(users).values({
      id: "user-1",
      email: "test@example.com",
      name: "Test User",
    });
    const [org] = await db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a" })
      .returning();
    orgId = org!.id;
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "C" })
      .returning();
    const [cn] = await db
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contact!.id,
        status: CREDIT_NOTE_STATUS.SENT,
        issueDate: "2026-03-10",
        contactName: "C",
        reason: "correction",
        origin: "external",
      })
      .returning();
    const [invoice] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId: contact!.id,
        status: INVOICE_STATUS.SENT,
        issueDate: "2026-03-10",
        dueDate: "2026-04-10",
        invoiceNumber: "I1",
        contactName: "C",
      })
      .returning();
    const [expense] = await db
      .insert(expenses)
      .values({
        orgId,
        expenseNumber: "E1",
        expenseDate: "2026-03-10",
        total: "10.00",
        taxAmount: "0.00",
        supplierInvoiceNumber: "S1",
      })
      .returning();
    ids.creditNote = cn!.id;
    ids.invoice = invoice!.id;
    ids.expense = expense!.id;

    // The test DDL is the new shape; put the old shape back.
    await db.execute(
      sql.raw('ALTER TABLE "document_flag" DROP COLUMN "credit_note_id"'),
    );

    ids.docA = (
      await seedDoc("credit_note", "A1", {
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedCreditNoteId: ids.creditNote,
      })
    ).id;
    await seedFlag("cancelled_in_source", "open", ids.docA);
    ids.docB = (await seedDoc("credit_note", "B1")).id;
    await seedFlag("number_conflict", "open", ids.docB);
    ids.docC = (await seedDoc("credit_note", "C1")).id;
    await seedFlag("possible_duplicate", "open", ids.docC);
    ids.docD = (await seedDoc("credit_note", "D1")).id;
    await seedFlag("number_conflict", "resolved", ids.docD);
    ids.docE = (await seedDoc("invoice", "E1")).id;
    await seedFlag("number_conflict", "open", ids.docE, {
      invoiceId: ids.invoice,
    });
    ids.docF = (await seedDoc("invoice", "F1")).id;
    await seedFlag("possible_duplicate", "open", ids.docF, {
      expenseId: ids.expense,
    });

    await runMigration(db);
  });

  afterAll(async () => {
    await teardown();
  });

  it("backfills credit_note_id from the matched credit note", async () => {
    const flags = await flagsOf(ids.docA);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.creditNoteId).toBe(ids.creditNote);
  });

  it("deletes open sale credit-note flags that have no target, so the repair decides the row again", async () => {
    expect(await flagsOf(ids.docB)).toEqual([]);
    expect(await flagsOf(ids.docC)).toEqual([]);
  });

  it("keeps handled, invoice and expense flags as they were", async () => {
    const [d] = await flagsOf(ids.docD);
    expect(d).toMatchObject({ status: "resolved", creditNoteId: null });
    const [e] = await flagsOf(ids.docE);
    expect(e).toMatchObject({ invoiceId: ids.invoice, creditNoteId: null });
    const [f] = await flagsOf(ids.docF);
    expect(f).toMatchObject({ expenseId: ids.expense, creditNoteId: null });
  });
});
