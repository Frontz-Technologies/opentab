import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentLinks,
  documents,
  invoiceSequences,
  organisations,
  payments,
} from "@opentab/db/schema";
import { populateOrgDemo } from "../lib/demo/populate";
import { DEMO_ORG } from "../lib/demo/data-pool";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(async () => {
  await teardown();
});

async function newOrg(slug: string) {
  const [org] = await db
    .insert(organisations)
    .values({
      name: DEMO_ORG.name,
      slug,
      countryCode: DEMO_ORG.countryCode,
      defaultCurrency: DEMO_ORG.defaultCurrency,
    })
    .returning();
  return org.id;
}

describe("populateOrgDemo on the document tables", () => {
  it("writes 48 invoices, 3 linked credit notes and 3 quotes, no old number series", async () => {
    const orgId = await newOrg("demo-docs");
    const result = await populateOrgDemo(db, orgId, 0xdeadbeef);
    expect(result).toMatchObject({ invoiceCount: 48, creditNoteCount: 3 });
    const docs = await db
      .select()
      .from(documents)
      .where(eq(documents.orgId, orgId));
    const of = (kind: string) => docs.filter((d) => d.kind === kind);
    expect(of("invoice")).toHaveLength(48);
    expect(of("credit_note")).toHaveLength(3);
    expect(result.quoteCount).toBe(3);
    expect(
      of("quote")
        .map((d) => [d.status, d.payableTotal])
        .sort(),
    ).toEqual([
      ["accepted", "123.99"],
      ["draft", "124.00"],
      ["sent", "180.50"],
    ]);
    const count = (status: string) =>
      of("invoice").filter((d) => d.status === status).length;
    expect(count("draft") + count("issued") + count("void")).toBe(48);
    expect(count("draft")).toBeGreaterThan(0);
    expect(count("void")).toBeGreaterThan(0);
    expect(of("invoice").some((d) => Number(d.paidTotal) > 0)).toBe(true);
    const links = await db
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.orgId, orgId));
    // Three credit notes, and the supplier credit of the purchases.
    expect(links).toHaveLength(4);
    expect(
      (await db.select().from(payments).where(eq(payments.orgId, orgId)))
        .length,
    ).toBeGreaterThan(0);
    expect(
      await db
        .select()
        .from(invoiceSequences)
        .where(
          and(
            eq(invoiceSequences.orgId, orgId),
            inArray(invoiceSequences.type, ["invoice", "credit_note"]),
          ),
        ),
    ).toHaveLength(0);
  });
});
