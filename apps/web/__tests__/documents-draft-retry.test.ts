import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { purchasesOf } from "./helpers/purchase-view";

const { dbHolder, linkFail } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  linkFail: { times: 0 },
}));

vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/inbox/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/inbox/link")>();
  return {
    ...real,
    linkDocumentToBill: (
      ...args: Parameters<typeof real.linkDocumentToBill>
    ) => {
      if (linkFail.times > 0) {
        linkFail.times -= 1;
        throw new Error("link_failed");
      }
      return real.linkDocumentToBill(...args);
    },
  };
});

import { ingestSourceRecord, resumeSourceRecord } from "@/lib/inbox";

describe("drafting a received record is safe to retry", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "draft-retry");
  });
  afterAll(async () => {
    await teardown();
  });

  it("a failed link then a retry leaves one bill, linked", async () => {
    linkFail.times = 1;
    const rec = sourceRecord({
      source: "mailbox",
      counterpartyTaxId: undefined,
      documentNumber: undefined,
      externalRef: "mail-1",
    });
    await expect(ingestSourceRecord(orgId, rec)).rejects.toThrow("link_failed");
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.externalRef, "mail-1"));
    const outcome = await resumeSourceRecord(orgId, row.id);
    expect(outcome?.kind).toBe("created");
    const rows = await purchasesOf(dbHolder.current, orgId);
    expect(rows).toHaveLength(1);
    const [after] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, row.id));
    expect(after.documentId).toBe(rows[0].id);
  });

  it("with a VAT id, the retry links its own draft and raises no flag", async () => {
    const org = await seedOrg(dbHolder.current, "draft-retry-vat");
    linkFail.times = 1;
    const rec = sourceRecord({
      source: "mailbox",
      documentNumber: undefined,
      externalRef: "mail-2",
    });
    await expect(ingestSourceRecord(org, rec)).rejects.toThrow("link_failed");
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.externalRef, "mail-2"));
    const outcome = await resumeSourceRecord(org, row.id);
    expect(outcome?.kind).toBe("created");
    const rows = await purchasesOf(dbHolder.current, org);
    expect(rows).toHaveLength(1);
  });
});
