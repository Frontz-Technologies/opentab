import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql, eq, and, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  users,
  organisations,
  inboundDocuments,
  documentFlags,
  connectorSyncStates,
  INBOUND_DOCUMENT_STATUS,
} from "../schema/index";

const statements = () =>
  readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "migrations",
      "20261216164403_source_review_reset.sql",
    ),
    "utf8",
  )
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

const runMigration = async (db: TestDatabase) => {
  for (const stmt of statements()) {
    await db.execute(sql.raw(stmt));
  }
};

const cursorA = {
  v: 1,
  rev: 4,
  environment: "production",
  accountKey: "k",
  startDate: "2022-01-01",
  baselineMark: "400000000000099",
  maxMarkSeen: "400000000000120",
  continuation: {
    nextPartitionKey: "a",
    nextRowKey: "b",
    savedAt: "2026-01-01T00:00:00Z",
  },
  partial: true,
  attempts: { "400000000000100": 3 },
  replayFrom: "400000000000050",
};

describe("source review reset migration", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;
  const ids: Record<string, string> = {};

  const seedDoc = async (
    orgId: string,
    ref: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) => {
    const [row] = await db
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_transmitted",
        externalRef: ref,
        amount: "100.00",
        rawPayloadJson: {
          invoiceHeader: { invoiceType: "14.1" },
          invoiceSummary: { totalGrossValue: "224.00" },
        },
        ...over,
      })
      .returning();
    return row;
  };

  beforeAll(async () => {
    const result = await createTestDb();
    db = result.db;
    teardown = result.teardown;

    await db.insert(users).values({
      id: "user-1",
      email: "test@example.com",
      name: "Test User",
    });
    const [orgA] = await db
      .insert(organisations)
      .values({ name: "Org A", slug: "org-a" })
      .returning();
    const [orgB] = await db
      .insert(organisations)
      .values({ name: "Org B", slug: "org-b" })
      .returning();
    orgAId = orgA.id;
    orgBId = orgB.id;

    ids.stopped = (await seedDoc(orgAId, "M1", {})).id;
    await db.insert(documentFlags).values({
      orgId: orgAId,
      kind: "amount_mismatch",
      inboundDocumentId: ids.stopped,
    });
    ids.stoppedB = (await seedDoc(orgBId, "M1", {})).id;
    ids.linked = (
      await seedDoc(orgAId, "M2", {
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
      })
    ).id;
    ids.ignored = (
      await seedDoc(orgAId, "M3", { status: INBOUND_DOCUMENT_STATUS.IGNORED })
    ).id;
    ids.ordinary = (
      await seedDoc(orgAId, "M4", {
        rawPayloadJson: {
          invoiceHeader: { invoiceType: "13.1" },
          invoiceSummary: { totalGrossValue: "124.00" },
        },
      })
    ).id;
    ids.credit = (
      await seedDoc(orgAId, "M5", {
        rawPayloadJson: {
          invoiceHeader: { invoiceType: "14.31" },
          invoiceSummary: { totalGrossValue: "50.00" },
        },
      })
    ).id;
    ids.mailbox = (
      await seedDoc(orgAId, "M6", { source: "mailbox", rawPayloadJson: null })
    ).id;
    ids.badGross = (
      await seedDoc(orgAId, "M7", {
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        rawPayloadJson: {
          invoiceHeader: { invoiceType: "13.1" },
          invoiceSummary: { totalGrossValue: "abc" },
        },
      })
    ).id;

    await db.insert(connectorSyncStates).values([
      { orgId: orgAId, connector: "mydata:transmitted", cursorJson: cursorA },
      { orgId: orgAId, connector: "mydata:received", cursorJson: cursorA },
      { orgId: orgBId, connector: "mydata:transmitted", cursorJson: null },
    ]);

    await runMigration(db);
  });

  afterAll(async () => {
    await teardown();
  });

  it("deletes stopped and credit-note documents with their flags", async () => {
    const gone = await db
      .select()
      .from(inboundDocuments)
      .where(
        inArray(inboundDocuments.id, [ids.stopped, ids.stoppedB, ids.credit]),
      );
    expect(gone).toEqual([]);

    const flags = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboundDocumentId, ids.stopped));
    expect(flags).toEqual([]);

    const kept = await db
      .select()
      .from(inboundDocuments)
      .where(
        inArray(inboundDocuments.id, [
          ids.linked,
          ids.ignored,
          ids.ordinary,
          ids.mailbox,
          ids.badGross,
        ]),
      );
    expect(kept.length).toBe(5);
  });

  it("backfills source gross amounts from the raw payload", async () => {
    const rows = await db
      .select()
      .from(inboundDocuments)
      .where(
        inArray(inboundDocuments.id, [
          ids.linked,
          ids.ignored,
          ids.ordinary,
          ids.mailbox,
          ids.badGross,
        ]),
      );
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(ids.linked)!.sourceGrossAmount).toBe("224.00");
    expect(byId.get(ids.ordinary)!.sourceGrossAmount).toBe("124.00");
    expect(byId.get(ids.ignored)!.sourceGrossAmount).toBe("224.00");
    expect(byId.get(ids.mailbox)!.sourceGrossAmount).toBeNull();
    expect(byId.get(ids.badGross)!.sourceGrossAmount).toBeNull();
  });

  it("resets the transmitted cursor for org A", async () => {
    const [state] = await db
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgAId),
          eq(connectorSyncStates.connector, "mydata:transmitted"),
        ),
      );
    const cursor = state.cursorJson as Record<string, unknown>;
    expect(cursor.baselineMark).toBe("0");
    expect(cursor.maxMarkSeen).toBe("0");
    expect(cursor.continuation).toBeNull();
    expect(cursor.attempts).toEqual({});
    expect(cursor.replayFrom).toBeNull();
    expect(cursor.partial).toBe(false);
    expect(cursor.rev).toBe(5);
    expect(cursor.startDate).toBe("2022-01-01");
    expect(cursor.environment).toBe("production");
    expect(cursor.accountKey).toBe("k");
    expect(cursor.v).toBe(1);
  });

  it("leaves the received cursor and org B state untouched", async () => {
    const [received] = await db
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgAId),
          eq(connectorSyncStates.connector, "mydata:received"),
        ),
      );
    expect(received.cursorJson).toEqual(cursorA);

    const [orgBState] = await db
      .select()
      .from(connectorSyncStates)
      .where(
        and(
          eq(connectorSyncStates.orgId, orgBId),
          eq(connectorSyncStates.connector, "mydata:transmitted"),
        ),
      );
    expect(orgBState).toBeDefined();
    expect(orgBState.cursorJson).toBeNull();
  });

  it("is safe to run twice", async () => {
    const before = await db.select().from(inboundDocuments);
    await expect(runMigration(db)).resolves.not.toThrow();
    const after = await db.select().from(inboundDocuments);
    expect(after.length).toBe(before.length);
    const shape = (rows: typeof before) =>
      rows.map((r) => [r.id, r.sourceGrossAmount]).sort();
    expect(shape(after)).toEqual(shape(before));
  });
});
