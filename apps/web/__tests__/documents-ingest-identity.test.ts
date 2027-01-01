import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";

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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: <T>(_orgId: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import { ingestSourceRecord, sourceRecordSchema } from "@/lib/inbox";

describe("ingest stores the source identity columns", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "ingest-identity");
  });
  afterAll(async () => teardown());

  const stored = async (externalRef: string) => {
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.externalRef, externalRef),
        ),
      );
    return row!;
  };

  it("keeps uid, bare number, withheld amount and direction", async () => {
    const record = sourceRecord({
      source: "mydata_transmitted",
      direction: "sale",
      sourceUid: "UID-INGEST-1",
      bareNumber: "42",
      withheldAmount: "5.00",
    });
    await ingestSourceRecord(orgId, record);
    expect(await stored(record.externalRef)).toMatchObject({
      direction: "sale",
      sourceUid: "UID-INGEST-1",
      bareNumber: "42",
      withheldAmount: "5.00",
    });
  });

  it("stores the null identity fields of a source without them", async () => {
    const record = sourceRecord();
    await ingestSourceRecord(orgId, record);
    expect(await stored(record.externalRef)).toMatchObject({
      direction: "purchase",
      sourceUid: null,
      bareNumber: null,
      withheldAmount: null,
    });
  });

  it("refuses a record that does not state its direction", () => {
    const { direction: _direction, ...withoutDirection } = sourceRecord();
    expect(() => sourceRecordSchema.parse(withoutDirection)).toThrow();
  });

  it("refuses an unknown direction", () => {
    expect(() =>
      sourceRecordSchema.parse({ ...sourceRecord(), direction: "both" }),
    ).toThrow();
  });
});
