import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { documents, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { getOutstanding } from "@/lib/reports";
import { populateOrgDemo } from "../lib/demo/populate";
import { resetDemoOrg } from "../lib/demo/reset";
import { ctxFor, ORG, setupDb } from "./helpers/capability-fixtures";
import { oldSaleTableCounts } from "./helpers/sale-day";
import { setSharedDb } from "./helpers/shared-db-mock";

// The demo day on the document tables: populate, the reset the capability
// uses, populate again. Only the connection is mocked; the real reports,
// search and demo code run on the test database.
const h = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return h.db;
  },
}));

let db: Db;
let teardown: () => Promise<void>;
let ctx: ReturnType<typeof ctxFor>;

/** One page of search_invoices at a time, until none follows. */
async function openBalanceSum(): Promise<number> {
  let cursor: string | undefined;
  let cents = 0;
  do {
    const page = await execute(
      "search_invoices",
      { limit: 50, ...(cursor ? { cursor } : {}) },
      ctx,
    );
    if (!page.ok) {
      throw new Error(
        `search_invoices was refused: ${JSON.stringify(page.error)}`,
      );
    }
    for (const item of page.data.items) {
      cents += Math.round(Number(item.openBalance ?? 0) * 100);
    }
    cursor = page.data.nextCursor ?? undefined;
  } while (cursor);
  return cents / 100;
}

async function expectDemoDay() {
  expect(await oldSaleTableCounts(db)).toMatchObject({
    invoices: 0,
    items: 0,
    notes: 0,
    note_items: 0,
  });
  const issued = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.orgId, ORG), eq(documents.kind, "invoice")));
  expect(issued).toHaveLength(48);
  const outstanding = await getOutstanding(ORG, db, {
    today: new Date().toISOString().slice(0, 10),
  });
  expect((await openBalanceSum()).toFixed(2)).toBe(
    outstanding.total.toFixed(2),
  );
}

describe("a demo day: fill, reset, fill again", () => {
  beforeAll(async () => {
    const setup = await setupDb();
    db = setup.db;
    teardown = setup.teardown;
    h.db = db;
    setSharedDb(db);
    ctx = ctxFor(db);
    await db
      .update(organisations)
      .set({ isDemo: true })
      .where(eq(organisations.id, ORG));
  });

  afterAll(async () => {
    await teardown();
  });

  it("fills the demo organisation", async () => {
    await populateOrgDemo(db, ORG);
    await expectDemoDay();
  });

  it("resets and fills again with the reset the capability uses", async () => {
    await resetDemoOrg(db as never, ORG);
    await expectDemoDay();
  });
});
