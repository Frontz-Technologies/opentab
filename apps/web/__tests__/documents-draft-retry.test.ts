import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";

const { dbHolder, linkFail } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  linkFail: { times: 0 },
}));

vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "key"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/link", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/documents/link")>();
  return {
    ...real,
    linkDocumentToExpense: (
      ...args: Parameters<typeof real.linkDocumentToExpense>
    ) => {
      if (linkFail.times > 0) {
        linkFail.times -= 1;
        throw new Error("link_failed");
      }
      return real.linkDocumentToExpense(...args);
    },
  };
});

import { ingestSourceRecord, resumeSourceRecord } from "@/lib/documents";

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

  it("a failed link then a retry leaves one expense, linked", async () => {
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
      .from(inboundDocuments)
      .where(eq(inboundDocuments.externalRef, "mail-1"));
    const outcome = await resumeSourceRecord(orgId, row.id);
    expect(outcome?.kind).toBe("created");
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(1);
    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after.matchedExpenseId).toBe(rows[0].id);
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
      .from(inboundDocuments)
      .where(eq(inboundDocuments.externalRef, "mail-2"));
    const outcome = await resumeSourceRecord(org, row.id);
    expect(outcome?.kind).toBe("created");
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, org));
    expect(rows).toHaveLength(1);
  });
});
