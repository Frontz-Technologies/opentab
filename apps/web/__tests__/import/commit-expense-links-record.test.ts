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

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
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
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
  storeSourceFile: vi.fn(),
  getFile: vi.fn(),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { commitImport } from "../../app/(app)/import/[entity]/actions";
import { autoMap } from "@/lib/import/core/mapper";
import { expensesImporter } from "@/lib/import/importers/expenses";
import { ingestSourceRecord } from "@/lib/documents";

describe("an imported expense and a later tax-office record", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "import-links-record");
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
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
      importId: "tmp_00000000-0000-4000-8000-000000000000",
      mapping,
      skippedByUser: [],
      autoCreateToggles: {},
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
