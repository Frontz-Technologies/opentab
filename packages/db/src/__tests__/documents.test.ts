import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";
import {
  users,
  organisations,
  inboxItems,
  documentFlags,
  connectorSyncStates,
  INBOX_ITEM_STATUS,
  INBOX_ITEM_SOURCE,
  DOCUMENT_FLAG_KIND,
} from "../schema/index";
import { and, eq, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";

describe("documents schema foreign keys", () => {
  // Foreign-key targets are lazy callbacks; resolving them proves each one
  // points at the table the migration references.
  const targets = (table: Parameters<typeof getTableConfig>[0]) =>
    getTableConfig(table).foreignKeys.map((fk) => [
      fk.reference().columns[0].name,
      getTableName(fk.reference().foreignTable),
    ]);

  it("document_flag links to org, inbox item and document", () => {
    expect(targets(documentFlags)).toEqual([
      ["org_id", "organisation"],
      ["org_id", "inbox_item"],
      ["org_id", "document"],
      ["org_id", "document"],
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

  const inboxValues = (orgId: string, externalRef: string) => ({
    orgId,
    source: "mydata_received" as const,
    direction: "purchase" as const,
    kind: "bill" as const,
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
      .values(testOrg({ name: "Org A", slug: "org-a" }))
      .returning();
    orgAId = orgA.id;

    const [orgB] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org B", slug: "org-b" }))
      .returning();
    orgBId = orgB.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("inbox_item: source amount columns default to null and round-trip", async () => {
    const [plain] = await db
      .insert(inboxItems)
      .values(inboxValues(orgBId, "REF-AMOUNTS-1"))
      .returning();
    expect(plain.sourceGrossAmount).toBeNull();
    expect(plain.selfAssessedVat).toBeNull();
    expect(plain.reviewReason).toBeNull();

    const [row] = await db
      .insert(inboxItems)
      .values({
        ...inboxValues(orgBId, "REF-AMOUNTS-2"),
        sourceGrossAmount: "224.00",
        selfAssessedVat: "24.00",
        reviewReason: "totals_differ",
      })
      .returning();
    expect(row.sourceGrossAmount).toBe("224.00");
    expect(row.selfAssessedVat).toBe("24.00");
    expect(row.reviewReason).toBe("totals_differ");
  });

  it("inbox_item: scoped select and update isolate by org", async () => {
    await db.insert(inboxItems).values(inboxValues(orgAId, "REF-1"));
    const [rowB] = await db
      .insert(inboxItems)
      .values(inboxValues(orgBId, "REF-1"))
      .returning();

    const scopedA = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.orgId, orgAId));
    expect(scopedA.length).toBe(1);
    expect(scopedA[0].orgId).toBe(orgAId);

    const updated = await db
      .update(inboxItems)
      .set({ status: INBOX_ITEM_STATUS.IGNORED })
      .where(and(eq(inboxItems.id, rowB.id), eq(inboxItems.orgId, orgAId)))
      .returning();
    expect(updated.length).toBe(0);

    const [orgBRow] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, rowB.id));
    expect(orgBRow.status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("inbox_item: unique (org_id, source, external_ref) is per org", async () => {
    const [first] = await db
      .insert(inboxItems)
      .values(inboxValues(orgAId, "REF-U"))
      .returning();
    expect(first.source).toBe(INBOX_ITEM_SOURCE.MYDATA_RECEIVED);

    await expect(
      db.insert(inboxItems).values(inboxValues(orgAId, "REF-U")),
    ).rejects.toThrow();

    await db.insert(inboxItems).values(inboxValues(orgBId, "REF-U"));

    await db.insert(inboxItems).values({
      ...inboxValues(orgAId, "REF-U"),
      source: INBOX_ITEM_SOURCE.MAILBOX,
    });
  });

  it("document_flag: scoped select and update isolate by org", async () => {
    const [docA] = await db
      .insert(inboxItems)
      .values(inboxValues(orgAId, "REF-FLAG-A"))
      .returning();
    const [docB] = await db
      .insert(inboxItems)
      .values(inboxValues(orgBId, "REF-FLAG-B"))
      .returning();

    const [flagA] = await db
      .insert(documentFlags)
      .values({
        orgId: orgAId,
        inboxItemId: docA.id,
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        detailJson: { a: 1 },
      })
      .returning();
    const [flagB] = await db
      .insert(documentFlags)
      .values({
        orgId: orgBId,
        inboxItemId: docB.id,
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
