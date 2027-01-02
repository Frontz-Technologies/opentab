import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { inboxItems } from "@opentab/db/schema";
import { seedOrg, seedFile } from "../helpers/documents-fixtures";
import { seedBill } from "../helpers/purchase-view";
import { orgScope } from "../helpers/org-scope";
import {
  countExpenseIssues,
  countOpenMailFiles,
  describeExceptions,
  getScorecard,
  isAmountLocked,
  labelTargets,
  listExceptions,
  listInbox,
  searchDocuments,
} from "@/lib/inbox";

// Each reader asks for another organisation's rows from inside its own scope:
// row-level security alone must hide them.

describe("inbox readers under row-level security", () => {
  let ctx: Awaited<ReturnType<typeof createTestDb>>;
  let own: string;
  let other: string;
  let billId: string;
  let itemId: string;

  beforeAll(async () => {
    ctx = await createTestDb();
    own = await seedOrg(ctx.db, "rls-own");
    other = await seedOrg(ctx.db, "rls-other");
    billId = (await seedBill(ctx.db, other)).id;
    const file = await seedFile(ctx.db, other);
    const [item] = await ctx.db
      .insert(inboxItems)
      .values({
        orgId: other,
        direction: "purchase",
        kind: "bill",
        source: "mailbox",
        externalRef: "rls-1",
        fileId: file.id,
        fetchedAt: new Date(),
        rawPayloadJson: { read: { state: "failed" } },
      })
      .returning();
    itemId = item.id;
  });
  afterAll(async () => ctx.teardown());

  /** A card naming the other organisation's rows, built as the owner. */
  const card = async () => ({
    ...(await listExceptions(other, {}, ctx.db))[0],
    inboxItemId: itemId,
    expenseId: billId,
  });

  const today = new Date().toISOString().slice(0, 10);

  const rowReaders = (scope: string, row: Awaited<ReturnType<typeof card>>) =>
    orgScope(
      ctx.db,
      scope,
    )(async (db) => ({
      issues: (await countExpenseIssues(other, db)).any,
      mail: (await countOpenMailFiles(other, db)).needsAttention,
      labels: (
        await labelTargets(other, [{ type: "purchase", id: billId }], db)
      ).length,
      described: (await describeExceptions(other, [row], db))[0].number,
      locked: await isAmountLocked(other, billId, db),
    }));

  it("shows the owner its rows and another organisation none of them", async () => {
    const row = await card();
    const seen = await rowReaders(other, row);
    expect(seen).toMatchObject({ mail: 1, labels: 1 });
    expect(seen.issues).toBeGreaterThan(0);
    expect(await rowReaders(own, row)).toEqual({
      issues: 0,
      mail: 0,
      labels: 0,
      described: null,
      locked: false,
    });
  });

  // These read the company's zone first, and the company itself is hidden.
  it.each<[string, (db: Db) => Promise<unknown>]>([
    ["listExceptions", (db) => listExceptions(other, {}, db)],
    ["listInbox", (db) => listInbox(other, { page: 1 }, db)],
    ["getScorecard", (db) => getScorecard(other, today, db)],
    ["searchDocuments", (db) => searchDocuments(other, {}, db)],
  ])("%s reads nothing of another organisation", async (_name, read) => {
    await expect(orgScope(ctx.db, other)(read)).resolves.toBeDefined();
    await expect(orgScope(ctx.db, own)(read)).rejects.toThrow(
      "Organisation not found",
    );
  });
});
