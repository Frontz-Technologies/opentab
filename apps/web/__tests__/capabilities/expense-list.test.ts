import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expenseCategories, organisations } from "@opentab/db/schema";
import { testOrg } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { createDocument } from "../books/writer-fixtures";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

// The expense list reads its rows, counts and the category picker in one call.

const OTHER = "33333333-3333-4333-8333-333333333333";

let db: Db;
let teardown: () => Promise<void>;

const category = (orgId: string, name: string, over: object = {}) => ({
  orgId,
  groupCode: "other",
  code: name,
  name,
  ...over,
});

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
  await db
    .insert(expenseCategories)
    .values([
      category(ORG, "Second", { sortOrder: 2 }),
      category(ORG, "Off", { sortOrder: 1, active: false }),
      category(ORG, "First", { sortOrder: 1 }),
      category(OTHER, "Theirs", { sortOrder: 0 }),
    ]);
  const test = db as Parameters<typeof createDocument>[0];
  await createDocument(test, ORG, "bill", {});
  await createDocument(test, ORG, "supplier_credit", {});
  await createDocument(test, ORG, "invoice", {});
  await createDocument(test, OTHER, "bill", {});
});
afterAll(async () => teardown());

async function search(input: object) {
  const out = await execute("search_bills", input, ctxFor(db));
  if (!out.ok) throw new Error(out.error.code);
  return out.data as {
    items: { kind: string }[];
    total: number;
    categories?: { name: string }[];
  };
}

describe("search_bills for the expense list", () => {
  it("adds the categories that are on, in the picker's order", async () => {
    const list = await search({ withCategories: true });
    expect(list.categories?.map((c) => c.name)).toEqual(["First", "Second"]);
  });

  it("leaves them out unless asked, with the same rows", async () => {
    const plain = await search({});
    expect(plain.categories).toBeUndefined();
    const { categories, ...rows } = await search({ withCategories: true });
    expect(categories).toBeDefined();
    expect(rows).toEqual(plain);
  });

  it("lists only the organisation's expenses", async () => {
    const list = await search({});
    expect(list.total).toBe(2);
    expect(list.items.map((i) => i.kind).sort()).toEqual([
      "bill",
      "supplier_credit",
    ]);
  });
});
