import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  sourceRecord,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";

/**
 * A keyed draft the user edited (its VAT moved away from the record's) is only
 * adopted when the VAT agrees: `settleStoredRow` re-checks VAT after the claim
 * (`vat_differs` -> flag, link undone), so a disagreeing draft keeps its
 * amounts and never links. `use_source` cannot overwrite a disagreeing VAT, so
 * it stays unsupported; `keep` resolves and ignores the row.
 */
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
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

import {
  draftKeyFor,
  ingestSourceRecord,
  resolveFlag,
  resumeSourceRecord,
} from "@/lib/documents";

describe("settleStoredRow adopts a keyed draft only when the VAT agrees", () => {
  let teardown: () => Promise<void>;
  let orgCounter = 0;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });

  afterAll(async () => {
    await teardown();
  });

  beforeEach(async () => {
    orgCounter += 1;
    orgId = await seedOrg(dbHolder.current, `vat-adoption-${orgCounter}`);
  });

  /** Stores a row whose VAT (30.00) disagrees with the keyed draft's (24.00). */
  async function seedRowWithKeyedDraft() {
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({ bookedVat: "30.00" }),
      { manualOnly: true },
    );
    expect(outcome.kind).toBe("unmatched");
    const [row] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.orgId, orgId));
    // The older two-step try left the keyed draft, then the user edited its VAT.
    const draft = await seedExpense(dbHolder.current, orgId, {
      importIdempotencyKey: draftKeyFor(row),
      currencyCode: "EUR",
    });
    return { row, draft };
  }

  it("flags a keyed draft whose VAT disagrees and leaves it untouched", async () => {
    const { row, draft } = await seedRowWithKeyedDraft();

    const result = await resumeSourceRecord(orgId, row.id);
    if (!result || result.kind !== "flagged")
      throw new Error("expected flagged");
    expect(result.inboundDocumentId).toBe(row.id);
    expect(result.flagIds).toHaveLength(1);

    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(flag.expenseId).toBe(draft.id);

    // The link was undone: the row is still unmatched and unlinked.
    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(after.matchedExpenseId).toBeNull();

    // The edited draft was not touched, and no second expense exists.
    const [kept] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, draft.id));
    expect(kept.total).toBe("124.00");
    expect(kept.taxAmount).toBe("24.00");
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(1);
  });

  it("does not raise a second flag when the same row is resumed again", async () => {
    const { row, draft } = await seedRowWithKeyedDraft();

    const first = await resumeSourceRecord(orgId, row.id);
    if (!first || first.kind !== "flagged") throw new Error("expected flagged");

    // The flag already on the row stops the second resume: nothing is raised twice.
    expect(await resumeSourceRecord(orgId, row.id)).toBeNull();

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(1);
    expect(flags[0].kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flags[0].expenseId).toBe(draft.id);

    // The row stays unmatched and unlinked, waiting for a person.
    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
    expect(after.matchedExpenseId).toBeNull();
  });

  it("keeps the use_source unsupported and links the record", async () => {
    const { row, draft } = await seedRowWithKeyedDraft();

    const result = await resumeSourceRecord(orgId, row.id);
    if (!result || result.kind !== "flagged")
      throw new Error("expected flagged");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));

    // The VAT disagrees, so "use myDATA values" cannot apply.
    expect(
      await resolveWithShownAmounts(dbHolder.current, orgId, flag.id),
    ).toEqual({
      kind: "unsupported",
    });
    const [stillOpen] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(stillOpen.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);

    expect(await resolveFlag(orgId, flag.id, "keep")).toEqual({
      kind: "resolved",
    });

    const [closed] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(closed.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);

    const [after] = await dbHolder.current
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(after.matchedExpenseId).toBe(draft.id);
    expect(after.linkMethod).toBe("entered");

    const [untouched] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, draft.id));
    expect(untouched.taxAmount).toBe("24.00");
    const rows = await dbHolder.current
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.orgId, orgId));
    expect(rows).toHaveLength(1);
  });
});
