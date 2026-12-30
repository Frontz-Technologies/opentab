import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, expenses, inboundDocuments } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import {
  createExpenseFromSourceRecord,
  ingestSourceRecord,
} from "@/lib/documents";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => {
  await teardown();
});

const billsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));
const expensesOf = (orgId: string) =>
  db.select().from(expenses).where(eq(expenses.orgId, orgId));

describe("an arriving purchase", () => {
  it("is booked as a bill, never as an expense", async () => {
    const org = await seedOrg(db, "s3-default");

    const out = await ingestSourceRecord(
      org,
      sourceRecord({ source: "mailbox" }),
    );

    expect(out.kind).toBe("created");
    expect(await billsOf(org)).toMatchObject([
      { kind: "bill", origin: "mailbox", paidTotal: "0.00" },
    ]);
    expect(await expensesOf(org)).toHaveLength(0);
  });

  it("an unread file is not booked by the button", async () => {
    const org = await seedOrg(db, "s3-unread");
    const [row] = await db
      .insert(inboundDocuments)
      .values({
        orgId: org,
        countryCode: "GR",
        kind: "receipt",
        source: "mailbox",
        direction: "purchase",
        externalRef: "unread-1",
      })
      .returning();

    const result = await createExpenseFromSourceRecord(org, row.id);

    expect(result).toEqual({ kind: "unsupported", reason: "incomplete" });
    expect(await billsOf(org)).toHaveLength(0);
    expect(await expensesOf(org)).toHaveLength(0);
  });
});
