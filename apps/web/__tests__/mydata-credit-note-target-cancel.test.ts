import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  organisations,
  documents,
} from "@opentab/db/schema";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { records } from "./helpers/sync";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

const { applyCancellation, findSourceRow } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/record-dispatch");
const { emptyCursor } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/cursor");
const { emptyCounts } =
  await import("../lib/country/providers/gr/integrations/mydata/inbound/counts");

let teardown: () => Promise<void>;

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});

describe("a source row linked to a credit note", () => {
  it("is found with its credit note, and a cancellation of a note issued here only flags the row", async () => {
    const db = dbHolder.current;
    const [org] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "O", slug: "cn-target-cancel", countryCode: "GR" }),
      )
      .returning();
    const cn = await seedSaleDocument(db, org.id, { kind: "credit_note" });
    const [doc] = await db
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: org.id,
        kind: "supplier_credit",
        source: "mydata_transmitted",
        externalRef: "400000000099999",
        documentId: cn,
        status: 2,
      })
      .returning();

    const found = await findSourceRow(
      org.id,
      "mydata_transmitted",
      "400000000099999",
    );
    expect(found?.documentId).toBe(cn);

    const counts = emptyCounts();
    await applyCancellation(
      {
        orgId: org.id,
        direction: "transmitted",
        startDate: "2026-01-01",
        dryRun: false,
        records: records(org.id),
        tried: new Set<string>(),
        counts,
      },
      { invoiceMark: "400000000099999", cancellationMark: "400000000099998" },
      emptyCursor("2026-01-01", "production", "test"),
    );

    const flags = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, org.id));
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      kind: "cancelled_in_source",
      inboxItemId: doc.id,
      documentId: cn,
    });
    // The credit note is left as it is: nothing is sent to the tax authority.
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, cn));
    expect(after.status).toBe("issued");
  });
});
