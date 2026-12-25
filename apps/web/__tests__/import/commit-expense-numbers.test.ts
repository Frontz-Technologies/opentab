import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import { organisations, expenses } from "@opentab/db/schema";

// Numbers of imported expenses: a re-import or a repeated row burns none.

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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("@/lib/activities/record", () => ({
  recordActivityInTx: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/tenancy/pool", () => ({
  get appDb() {
    return dbHolder.current;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/expenses/file-storage", () => ({
  getImportTempFile: async () => fakeFileBuffer.current,
  deleteTempFile: async () => undefined,
  storeImportTempFile: async () => "test-key",
}));

import { nextSequenceNumbers } from "@/lib/sequences";
import { commitImport } from "../../app/(app)/import/[entity]/actions";

async function commit(rows: Record<string, string>[]) {
  const headers = Object.keys(rows[0]);
  const lines = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => r[h]).join(",")),
  ];
  fakeFileBuffer.current = Buffer.from(lines.join("\n"));
  return commitImport({
    entityKey: "expenses",
    importId: "tmp_00000000-0000-4000-8000-000000000000",
    mapping: Object.fromEntries(headers.map((h) => [h, h])),
    skippedByUser: [],
    autoCreateToggles: {},
  });
}

describe("commitImport: expense numbers", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Test", slug: "t-import-numbers", countryCode: "GR" })
      .returning();
    orgId = org.id;
    getSessionMock.mockResolvedValue({
      org: { id: orgId },
      user: { id: "user-1" },
      role: "owner",
    });
  });
  afterAll(async () => teardown());

  const row = (supplierInvoiceNumber: string) => ({
    expenseDate: "2026-04-25",
    total: "100.00",
    supplierInvoiceNumber,
  });
  const numberOf = async (supplierNumber: string) =>
    (
      await dbHolder.current
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.orgId, orgId),
            eq(expenses.supplierInvoiceNumber, supplierNumber),
          ),
        )
    ).map((e) => e.expenseNumber);

  it("gives numbers only to rows that land: a re-import and a repeated row take none", async () => {
    await commit(["A", "B", "C"].map(row));
    expect(await numberOf("A")).toEqual(["EXP-0001"]);
    expect(await numberOf("B")).toEqual(["EXP-0002"]);
    expect(await numberOf("C")).toEqual(["EXP-0003"]);

    const again = await commit(["A", "B", "C"].map(row));
    expect(again.created).toBe(0);

    await commit(["D", "B", "E", "E"].map(row));
    expect(await numberOf("D")).toEqual(["EXP-0004"]);
    expect(await numberOf("E")).toEqual(["EXP-0005"]);

    // The next expense typed by hand continues the sequence without a gap.
    const [next] = await nextSequenceNumbers(
      dbHolder.current,
      orgId,
      "expense",
      1,
    );
    expect(next).toBe("EXP-0006");
  });
});
