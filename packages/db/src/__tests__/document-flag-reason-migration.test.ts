import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  users,
  organisations,
  expenses,
  inboundDocuments,
  documentFlags,
  INBOUND_DOCUMENT_STATUS,
} from "../schema/index";

const migrationFile = () => {
  const dir = join(__dirname, "..", "..", "migrations");
  const name = readdirSync(dir).find((f) =>
    f.endsWith("_document_flag_reason.sql"),
  );
  if (!name) throw new Error("document flag reason migration not found");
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

describe("document flag reason migration", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgId: string;
  const ids: Record<string, string> = {};

  const seedDoc = async (
    ref: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        direction: "purchase",
        externalRef: ref,
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
        ...over,
      })
      .returning();
    return row!;
  };

  const seedFlag = async (
    kind: string,
    status: "open" | "resolved" | "dismissed",
    inboundDocumentId: string,
    over: { expenseId?: string; detailJson?: Record<string, unknown> } = {},
  ) => {
    await db.insert(documentFlags).values({
      orgId,
      kind,
      status,
      inboundDocumentId,
      expenseId: over.expenseId ?? null,
      detailJson: over.detailJson ?? null,
    });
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
    ids.expense = expense!.id;

    ids.docA = (await seedDoc("A1")).id;
    await seedFlag("possible_duplicate", "open", ids.docA, {
      detailJson: { documentAmount: "10.00" },
    });
    ids.docB = (await seedDoc("B1")).id;
    await seedFlag("amount_mismatch", "open", ids.docB, {
      expenseId: ids.expense,
    });
    ids.docC = (await seedDoc("C1")).id;
    await seedFlag("number_conflict", "open", ids.docC, {
      detailJson: { reason: "several" },
    });
    ids.docD = (
      await seedDoc("D1", {
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: ids.expense,
      })
    ).id;
    await seedFlag("amount_mismatch", "open", ids.docD, {
      expenseId: ids.expense,
      detailJson: { documentAmount: "10.00" },
    });
    ids.docE = (await seedDoc("E1")).id;
    await seedFlag("possible_duplicate", "dismissed", ids.docE);
    ids.docG = (
      await seedDoc("G1", {
        source: "mailbox",
        rawPayloadJson: { read: { state: "done", settled: true, tries: 5 } },
      })
    ).id;
    await seedFlag("possible_duplicate", "open", ids.docG, {
      expenseId: ids.expense,
    });
    // A closed flag of another kind next to an old open card: the repair skips
    // a row with a flag of any status, so both go.
    ids.docJ = (await seedDoc("J1")).id;
    await seedFlag("cancelled_in_source", "resolved", ids.docJ);
    await seedFlag("possible_duplicate", "open", ids.docJ, {
      expenseId: ids.expense,
    });
    ids.docK = (await seedDoc("K1", { currency: null })).id;
    ids.docL = (await seedDoc("L1", { source: "mailbox", currency: null })).id;
    ids.docF = (await seedDoc("F1")).id;
    await seedFlag("source_review", "open", ids.docF);

    await runMigration(db);
  });

  afterAll(async () => {
    await teardown();
  });

  it("deletes open flags of an unlinked record that carry no reason", async () => {
    expect(await flagsOf(ids.docA)).toEqual([]);
    expect(await flagsOf(ids.docB)).toEqual([]);
  });

  it("keeps a flag that already has a reason", async () => {
    const flags = await flagsOf(ids.docC);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.detailJson).toMatchObject({ reason: "several" });
  });

  it("sets lines_differ on an open flag of a linked record", async () => {
    const flags = await flagsOf(ids.docD);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.detailJson).toMatchObject({
      reason: "lines_differ",
      documentAmount: "10.00",
    });
  });

  it("marks a mail file as not settled when its card is deleted, so the sweep reads it again", async () => {
    expect(await flagsOf(ids.docG)).toEqual([]);
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, ids.docG));
    expect(row!.rawPayloadJson).toMatchObject({
      read: { settled: false, tries: 0 },
    });
  });

  it("deletes the closed flags of a row whose old card is deleted, so the repair takes it up", async () => {
    expect(await flagsOf(ids.docJ)).toEqual([]);
  });

  it("states euro on a myDATA record with no currency, and leaves a mail file's unknown", async () => {
    const currencyOf = async (id: string) =>
      (
        await db
          .select({ currency: inboundDocuments.currency })
          .from(inboundDocuments)
          .where(eq(inboundDocuments.id, id))
      )[0]!.currency;
    expect(await currencyOf(ids.docK)).toBe("EUR");
    expect(await currencyOf(ids.docL)).toBeNull();
  });

  it("leaves handled flags untouched", async () => {
    const [e] = await flagsOf(ids.docE);
    expect(e).toMatchObject({ status: "dismissed" });
    expect(e!.detailJson ?? {}).not.toHaveProperty("reason");
  });

  it("leaves flags of a kind the migration does not touch", async () => {
    expect(await flagsOf(ids.docF)).toHaveLength(1);
  });
});
