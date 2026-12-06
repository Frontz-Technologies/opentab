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
import { and, eq } from "drizzle-orm";

describe("documents schema org isolation", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  const inboundValues = (orgId: string, externalRef: string) => ({
    orgId,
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
