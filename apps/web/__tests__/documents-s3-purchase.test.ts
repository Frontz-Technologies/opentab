import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, inboxItems } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { ingestSourceRecord } from "@/lib/inbox";
import { createBillFromRecord } from "./helpers/inbox-writers";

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

describe("an arriving purchase", () => {
  it("is booked as a bill", async () => {
    const org = await seedOrg(db, "s3-default");

    const out = await ingestSourceRecord(
      org,
      sourceRecord({ source: "mailbox" }),
    );

    expect(out.kind).toBe("created");
    expect(await billsOf(org)).toMatchObject([
      { kind: "bill", origin: "mailbox", paidTotal: "0.00" },
    ]);
  });

  it("an unread file is not booked by the button", async () => {
    const org = await seedOrg(db, "s3-unread");
    const [row] = await db
      .insert(inboxItems)
      .values({
        orgId: org,
        kind: "bill",
        isReceipt: true,
        source: "mailbox",
        direction: "purchase",
        externalRef: "unread-1",
        fetchedAt: new Date("2026-01-01T00:00:00Z"),
      })
      .returning();

    const result = await createBillFromRecord(org, row.id);

    expect(result).toEqual({ kind: "unsupported", reason: "incomplete" });
    expect(await billsOf(org)).toHaveLength(0);
  });
});
