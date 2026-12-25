import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  creditNotes,
  documentLinks,
  documents,
  invoiceSequences,
  invoices,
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
  it("writes 48 invoices and 3 linked credit notes, nothing to the old tables", async () => {
    const orgId = await newOrg("demo-docs");
    const result = await populateOrgDemo(db, orgId, 0xdeadbeef, ["invoice"]);
    expect(result).toMatchObject({ invoiceCount: 48, creditNoteCount: 3 });
    const docs = await db
      .select()
      .from(documents)
      .where(eq(documents.orgId, orgId));
    const of = (kind: string) => docs.filter((d) => d.kind === kind);
    expect(of("invoice")).toHaveLength(48);
    expect(of("credit_note")).toHaveLength(3);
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
    expect(links).toHaveLength(3);
    expect(
      (await db.select().from(payments).where(eq(payments.orgId, orgId)))
        .length,
    ).toBeGreaterThan(0);
    expect(
      await db.select().from(invoices).where(eq(invoices.orgId, orgId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(creditNotes).where(eq(creditNotes.orgId, orgId)),
    ).toHaveLength(0);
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

  it("keeps the shape: the same seed gives the same draws as the old demo", async () => {
    const a = await newOrg("demo-docs-a");
    const b = await newOrg("demo-docs-b");
    await populateOrgDemo(db, a, 7, ["invoice"]);
    await populateOrgDemo(db, b, 7, []);
    const issueDates = async (orgId: string, table: "doc" | "old") =>
      (table === "doc"
        ? (
            await db
              .select()
              .from(documents)
              .where(
                and(eq(documents.orgId, orgId), eq(documents.kind, "invoice")),
              )
          ).map((d) => d.issueDate)
        : (
            await db.select().from(invoices).where(eq(invoices.orgId, orgId))
          ).map((i) => i.issueDate)
      ).sort();
    expect(await issueDates(a, "doc")).toEqual(await issueDates(b, "old"));
    expect(
      await db.select().from(documents).where(eq(documents.orgId, b)),
    ).toHaveLength(0);
  });
});
