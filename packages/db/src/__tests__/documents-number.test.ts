import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";
import { organisations, inboxItems } from "../schema/index";
import { and, eq } from "drizzle-orm";

describe("inbox_item number columns", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const result = await createTestDb();
    db = result.db;
    teardown = result.teardown;
    const [org] = await db
      .insert(organisations)
      .values(testOrg({ name: "Org A", slug: "org-a-number" }))
      .returning();
    orgId = org.id;
  });

  afterAll(async () => {
    await teardown();
  });

  it("round-trips document_number and document_number_normalized", async () => {
    const [inserted] = await db
      .insert(inboxItems)
      .values({
        direction: "purchase",
        source: "mydata_received",
        orgId,
        kind: "bill",
        externalRef: "N-1",
        documentNumber: "TPY 0012",
        documentNumberNormalized: "TPY12",
        counterpartyTaxId: "123456789",
      })
      .returning();

    const [row] = await db
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, inserted.id)));

    expect(row.documentNumber).toBe("TPY 0012");
    expect(row.documentNumberNormalized).toBe("TPY12");
  });

  it("looks up by org, tax id and normalized number", async () => {
    await db.insert(inboxItems).values({
      direction: "purchase",
      source: "mydata_received",
      orgId,
      kind: "bill",
      externalRef: "N-2",
      documentNumberNormalized: "TPY12",
      counterpartyTaxId: "123456789",
    });

    const rows = await db
      .select()
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.counterpartyTaxId, "123456789"),
          eq(inboxItems.documentNumberNormalized, "TPY12"),
        ),
      );

    expect(rows).toHaveLength(2);
  });
});
