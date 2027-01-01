import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documents } from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "../helpers/documents-fixtures";

// An imported bill carries the supplier's invoice number, so a record from
// the tax office for the same bill links to it instead of booking it twice.

const { dbHolder, getSessionMock, fakeFileBuffer } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fakeFileBuffer: { current: Buffer.from("") },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getFile: async () => fakeFileBuffer.current,
  deleteStoredFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { commitImport, signIn } from "../helpers/import-run";
import { autoMap } from "@/lib/import/core/mapper";
import { expensesImporter } from "@/lib/import/importers/expenses";
import { ingestSourceRecord } from "@/lib/inbox";

describe("an imported expense and a later tax-office record", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "import-links-record");
    await signIn(ctx.db, getSessionMock, orgId);
  });
  afterAll(async () => teardown());

  it("links the record to the imported expense, with real column names", async () => {
    const headers = [
      "Date",
      "Total",
      "Supplier",
      "Supplier VAT",
      "Invoice number",
    ];
    fakeFileBuffer.current = Buffer.from(
      `${headers.join(",")}\n2026-03-10,124.00,Supplier SA,EL123456789,TPY12`,
    );
    const mapping = autoMap(headers, expensesImporter.aliases) as Record<
      string,
      string
    >;
    expect(mapping["Invoice number"]).toBe("supplierInvoiceNumber");

    const result = await commitImport({
      entityKey: "expenses",
      mapping,
    });
    expect(result).toMatchObject({ created: 1, failed: 0 });

    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({ documentNumber: "TPY 12" }),
    );
    expect(out.kind).toBe("linked");
    const rows = await dbHolder.current
      .select()
      .from(documents)
      .where(eq(documents.orgId, orgId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "bill", number: "TPY12" });
  });
});
