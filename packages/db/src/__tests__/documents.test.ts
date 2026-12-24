import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  users,
  organisations,
  inboundDocuments,
  documentFlags,
  connectorSyncStates,
  INBOUND_DOCUMENT_STATUS,
  INBOUND_DOCUMENT_SOURCE,
  DOCUMENT_FLAG_KIND,
} from "../schema/index";
import { and, eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { expenseAttachments, invoiceAttachments } from "../schema/index";

describe("documents schema foreign keys", () => {
  // Foreign-key targets are lazy callbacks; resolving them proves each one
  // points at the table the migration references.
  const targets = (table: Parameters<typeof getTableConfig>[0]) =>
    getTableConfig(table).foreignKeys.map((fk) => [
      fk.reference().columns[0].name,
      getTableName(fk.reference().foreignTable),
    ]);

  it("document_flag links to org, invoice, expense, credit note, inbound document and document", () => {
    expect(targets(documentFlags)).toEqual([
      ["org_id", "organisation"],
      ["invoice_id", "invoice"],
      ["expense_id", "expense"],
      ["related_expense_id", "expense"],
      ["credit_note_id", "credit_note"],
      ["inbound_document_id", "inbound_document"],
      ["org_id", "document"],
      ["org_id", "document"],
    ]);
  });

  it("attachments link back to the source record", () => {
    expect(targets(invoiceAttachments)).toContainEqual([
      "inbound_document_id",
      "inbound_document",
    ]);
    expect(targets(expenseAttachments)).toContainEqual([
      "inbound_document_id",
      "inbound_document",
    ]);
  });

  it("connector_sync_state belongs to an org", () => {
    expect(targets(connectorSyncStates)).toEqual([["org_id", "organisation"]]);
  });
});

describe("documents schema org isolation", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  const inboundValues = (orgId: string, externalRef: string) => ({
    orgId,
    direction: "purchase" as const,
    countryCode: "GR",
    kind: "invoice",
    externalRef,
    amount: "10.00",
  });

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
    orgAId = orgA.id;

    const [orgB] = await db
      .insert(organisations)
      .values({ name: "Org B", slug: "org-b" })
      .returning();
    orgBId = orgB.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("inbound_document: source amount columns default to null and round-trip", async () => {
    const [plain] = await db
      .insert(inboundDocuments)
      .values(inboundValues(orgBId, "REF-AMOUNTS-1"))
      .returning();
    expect(plain.sourceGrossAmount).toBeNull();
    expect(plain.selfAssessedVat).toBeNull();
    expect(plain.reviewReason).toBeNull();

    const [row] = await db
      .insert(inboundDocuments)
      .values({
        ...inboundValues(orgBId, "REF-AMOUNTS-2"),
        sourceGrossAmount: "224.00",
        selfAssessedVat: "24.00",
        reviewReason: "totals_differ",
      })
      .returning();
    expect(row.sourceGrossAmount).toBe("224.00");
    expect(row.selfAssessedVat).toBe("24.00");
    expect(row.reviewReason).toBe("totals_differ");
  });

  it("inbound_document: scoped select and update isolate by org", async () => {
    await db.insert(inboundDocuments).values(inboundValues(orgAId, "REF-1"));
    const [rowB] = await db
      .insert(inboundDocuments)
      .values(inboundValues(orgBId, "REF-1"))
      .returning();

    const scopedA = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgAId));
    expect(scopedA.length).toBe(1);
    expect(scopedA[0].orgId).toBe(orgAId);

    const updated = await db
      .update(inboundDocuments)
      .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED })
      .where(
        and(
          eq(inboundDocuments.id, rowB.id),
          eq(inboundDocuments.orgId, orgAId),
        ),
      )
      .returning();
    expect(updated.length).toBe(0);

    const [orgBRow] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, rowB.id));
    expect(orgBRow.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("inbound_document: unique (org_id, source, external_ref) is per org", async () => {
    const [first] = await db
      .insert(inboundDocuments)
      .values(inboundValues(orgAId, "REF-U"))
      .returning();
    expect(first.source).toBe(INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED);

    await expect(
      db.insert(inboundDocuments).values(inboundValues(orgAId, "REF-U")),
    ).rejects.toThrow();

    await db.insert(inboundDocuments).values(inboundValues(orgBId, "REF-U"));

    await db.insert(inboundDocuments).values({
      ...inboundValues(orgAId, "REF-U"),
      source: INBOUND_DOCUMENT_SOURCE.MAILBOX,
    });
  });

  it("document_flag: scoped select and update isolate by org", async () => {
    const [docA] = await db
      .insert(inboundDocuments)
      .values(inboundValues(orgAId, "REF-FLAG-A"))
      .returning();
    const [docB] = await db
      .insert(inboundDocuments)
      .values(inboundValues(orgBId, "REF-FLAG-B"))
      .returning();

    const [flagA] = await db
      .insert(documentFlags)
      .values({
        orgId: orgAId,
        inboundDocumentId: docA.id,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        detailJson: { a: 1 },
      })
      .returning();
    const [flagB] = await db
      .insert(documentFlags)
      .values({
        orgId: orgBId,
        inboundDocumentId: docB.id,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        detailJson: { a: 1 },
      })
      .returning();
    expect(flagA.status).toBe("open");

    const scopedA = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgAId));
    expect(scopedA.length).toBe(1);
    expect(scopedA[0].orgId).toBe(orgAId);

    const updated = await db
      .update(documentFlags)
      .set({ status: "resolved" })
      .where(
        and(eq(documentFlags.id, flagB.id), eq(documentFlags.orgId, orgAId)),
      )
      .returning();
    expect(updated.length).toBe(0);
  });

  it("connector_sync_state: scoped reads and writes isolate by org; unique per org", async () => {
    await db.insert(connectorSyncStates).values({
      orgId: orgAId,
      connector: "mydata:received",
      cursorJson: { page: 1 },
    });
    const [stateB] = await db
      .insert(connectorSyncStates)
      .values({
        orgId: orgBId,
        connector: "mydata:received",
        cursorJson: { page: 1 },
      })
      .returning();

    const scopedA = await db
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.orgId, orgAId));
    expect(scopedA.length).toBe(1);
    expect(scopedA[0].orgId).toBe(orgAId);

    await expect(
      db.insert(connectorSyncStates).values({
        orgId: orgAId,
        connector: "mydata:received",
      }),
    ).rejects.toThrow();

    const updated = await db
      .update(connectorSyncStates)
      .set({ cursorJson: { page: 99 } })
      .where(
        and(
          eq(connectorSyncStates.id, stateB.id),
          eq(connectorSyncStates.orgId, orgAId),
        ),
      )
      .returning();
    expect(updated.length).toBe(0);
  });
});

describe("job_outbox", () => {
  it("resolves its org foreign key", async () => {
    const { jobOutbox } = await import("../schema/index");
    const fks = getTableConfig(jobOutbox).foreignKeys.map((fk) =>
      getTableName(fk.reference().foreignTable),
    );
    expect(fks).toEqual(["organisation"]);
  });
});
