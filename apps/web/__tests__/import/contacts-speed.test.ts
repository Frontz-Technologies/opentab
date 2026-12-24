import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, contacts } from "@opentab/db/schema";
import { resolveInvoiceContacts, linkExpenseSuppliers } from "@/lib/import";

// 5,000 rows against 20,000 saved contacts: matching must not scale with
// rows times contacts.
const texts = {
  notCreated: "x",
  ambiguous: () => "x",
  taxIdDiffers: () => "x",
  taxIdsInFile: () => "x",
};

describe("contact matching on a large file", () => {
  let ctx: Awaited<ReturnType<typeof createTestDb>>;
  let orgId: string;
  beforeAll(async () => {
    ctx = await createTestDb();
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Speed", slug: "t-speed", countryCode: "GR" })
      .returning();
    orgId = org.id;
    for (let i = 0; i < 20000; i += 2000) {
      await ctx.db.insert(contacts).values(
        Array.from({ length: 2000 }, (_, j) => ({
          orgId,
          type: "both" as const,
          displayName: `Customer ${i + j} Ltd`,
        })),
      );
    }
  }, 120000);
  afterAll(async () => ctx.teardown());

  const rows = (n: number, name: (i: number) => string) =>
    Array.from({ length: n }, (_, i) => ({
      kind: "ok" as const,
      rowNumber: i + 2,
      idempotencyKey: `k${i}`,
      data: { contactName: name(i), supplierName: name(i) } as Record<
        string,
        unknown
      >,
    }));

  it("matches 5,000 rows against 20,000 contacts in under 3 seconds", async () => {
    const input = rows(5000, (i) =>
      i % 2 ? `CUSTOMER ${i * 3} LTD` : `New Customer ${i} Ltd`,
    );
    const start = performance.now();
    const out = await resolveInvoiceContacts(
      ctx.db,
      orgId,
      input,
      true,
      [],
      texts,
    );
    const ms = performance.now() - start;
    console.log(`SPEED invoices ${Math.round(ms)} ms`);
    expect(out.filter((r) => r.kind === "blocked")).toHaveLength(0);
    expect(ms).toBeLessThan(3000);
  }, 120000);

  it("links 5,000 expenses against 20,000 contacts in under 3 seconds", async () => {
    const input = rows(5000, (i) => `CUSTOMER ${i * 3} LTD`);
    const start = performance.now();
    await linkExpenseSuppliers(ctx.db, orgId, input, [], texts);
    const ms = performance.now() - start;
    console.log(`SPEED expenses ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(3000);
  }, 120000);
});
