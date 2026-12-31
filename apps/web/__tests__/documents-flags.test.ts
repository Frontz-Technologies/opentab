import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import {
  fillOf,
  seedOrg,
  sourceRecord,
  resolveWithShownAmounts,
} from "./helpers/documents-fixtures";
import { purchaseLines, purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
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

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord } from "@/lib/inbox";
import { createFlag } from "@/lib/inbox/create-flag";
import { confirmNoVat, resolveFlag } from "./helpers/inbox-writers";

describe("document flags", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "flags-a");
    otherOrgId = await seedOrg(ctx.db, "flags-b");
  });

  afterAll(async () => {
    await teardown();
  });

  async function mismatch(org: string, ref: string, currency = "EUR") {
    const expense = await seedBill(dbHolder.current, org, {
      supplierInvoiceNumber: `N${ref}`,
      contactVatNumber: "123456789",
    });
    const outcome = await ingestSourceRecord(
      org,
      sourceRecord({
        externalRef: ref,
        documentNumber: `N${ref}`,
        amount: "150.00",
        currency,
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");
    return { expense, outcome, flagId: outcome.flagIds[0] };
  }

  const billTotal = async (org: string, id: string) =>
    (await purchasesOf(dbHolder.current, org)).find((b) => b.id === id)!.total;

  it("a later source with a different total raises amount_mismatch and leaves the amounts", async () => {
    const { expense, flagId } = await mismatch(orgId, "F1");

    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH);
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(flag.documentId).toBe(expense.id);
    expect(await billTotal(orgId, expense.id)).toBe("124.00");
  });

  it("use_source applies the source total, links the row and resolves", async () => {
    const { expense, outcome, flagId } = await mismatch(orgId, "F2");

    const result = await resolveWithShownAmounts(
      dbHolder.current,
      orgId,
      flagId,
      fillOf("150.00", "0.00"),
    );

    expect(result).toEqual({ kind: "resolved" });
    expect(await billTotal(orgId, expense.id)).toBe("150.00");
    expect(await purchaseLines(dbHolder.current, expense.id)).toMatchObject([
      { netAmount: "150.00", taxAmount: "0.00" },
    ]);
    const [doc] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, outcome.inboxItemId));
    expect(doc.documentId).toBe(expense.id);
    expect(doc.linkMethod).toBe("manual");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("keep resolves leaving the amounts; a mismatch card with a bill has no mark as done", async () => {
    const kept = await mismatch(orgId, "F3");
    const dismissed = await mismatch(orgId, "F4");

    expect(await resolveFlag(orgId, kept.flagId, "keep")).toEqual({
      kind: "resolved",
    });
    expect(await resolveFlag(orgId, dismissed.flagId, "dismiss")).toEqual({
      kind: "unsupported",
    });

    expect(await billTotal(orgId, kept.expense.id)).toBe("124.00");
    expect(await billTotal(orgId, dismissed.expense.id)).toBe("124.00");
  });

  it("resolving another org's flag changes nothing", async () => {
    const { expense, flagId } = await mismatch(orgId, "F5");

    const result = await resolveFlag(otherOrgId, flagId, "use_source");

    expect(result).toEqual({ kind: "not_found" });
    expect(await billTotal(orgId, expense.id)).toBe("124.00");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("confirmNoVat stores one resolved vat_zero_confirmed flag, even when called twice", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      taxAmount: "0.00",
    });

    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "confirmed",
    });
    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "confirmed",
    });

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.documentId, expense.id),
          eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
        ),
      );
    expect(flags).toHaveLength(1);
    expect(flags[0].status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("confirmNoVat refuses another org's bill", async () => {
    const expense = await seedBill(dbHolder.current, orgId);

    expect(await confirmNoVat(otherOrgId, expense.id)).toEqual({
      kind: "not_found",
    });
  });

  it("confirmNoVat adds one flag when called in parallel", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      taxAmount: "0.00",
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => confirmNoVat(orgId, expense.id)),
    );

    expect(results.every((r) => r.kind === "confirmed")).toBe(true);
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.documentId, expense.id));
    expect(flags).toHaveLength(1);
  });

  it("confirmNoVat refuses a bill that has VAT and adds no flag", async () => {
    const expense = await seedBill(dbHolder.current, orgId);

    expect(await confirmNoVat(orgId, expense.id)).toEqual({
      kind: "unsupported",
    });
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.documentId, expense.id));
    expect(flags).toHaveLength(0);
  });

  it("use_source is unsupported when the source currency differs", async () => {
    const { expense, flagId } = await mismatch(orgId, "F6", "USD");

    expect(
      await resolveWithShownAmounts(dbHolder.current, orgId, flagId),
    ).toEqual({
      kind: "unsupported",
    });
    expect(await billTotal(orgId, expense.id)).toBe("124.00");
  });

  it("keep links the source row to the bill, method entered", async () => {
    const { outcome, flagId } = await mismatch(orgId, "F7");

    await resolveFlag(orgId, flagId, "keep");

    const [doc] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, outcome.inboxItemId));
    expect(doc.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(doc.linkMethod).toBe("entered");
  });

  it("an unknown action is unsupported and changes nothing", async () => {
    const m = await mismatch(orgId, "FU1");

    for (const action of ["delete", "", "USE_SOURCE", undefined, null]) {
      expect(
        await resolveFlag(orgId, m.flagId, action as unknown as "keep"),
      ).toEqual({ kind: "unsupported" });
    }

    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, m.flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("a malformed id is not_found, never a database error", async () => {
    for (const id of ["not-a-uuid", "", "1; drop table x", "0".repeat(40)]) {
      expect(await resolveFlag(orgId, id, "keep")).toEqual({
        kind: "not_found",
      });
      expect(await confirmNoVat(orgId, id)).toEqual({ kind: "not_found" });
    }
  });

  it("resolving twice or resolving a dismissed flag changes nothing", async () => {
    const dismissed = await mismatch(orgId, "F8");
    await resolveFlag(orgId, dismissed.flagId, "keep");
    const twice = await mismatch(orgId, "F9");
    await resolveFlag(orgId, twice.flagId, "keep");

    expect(await resolveFlag(orgId, dismissed.flagId, "use_source")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect(await resolveFlag(orgId, twice.flagId, "use_source")).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });

    expect(await billTotal(orgId, dismissed.expense.id)).toBe("124.00");
    expect(await billTotal(orgId, twice.expense.id)).toBe("124.00");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, dismissed.flagId));
    expect(flag.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("use_source is unsupported on a possible_duplicate flag and changes nothing", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      supplierInvoiceNumber: "D-1",
      contactVatNumber: "314159265",
    });
    const outcome = await ingestSourceRecord(
      orgId,
      sourceRecord({
        externalRef: "DUP-USE",
        counterpartyTaxId: undefined,
        documentNumber: "D-1",
        amount: "124.00",
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, outcome.flagIds[0]));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);

    const result = await resolveWithShownAmounts(
      dbHolder.current,
      orgId,
      flag.id,
    );

    expect(result).toEqual({ kind: "unsupported" });
    const [after] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(after.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(await billTotal(orgId, expense.id)).toBe("124.00");
  });

  it("createFlag returns the existing flag for the same source row and kind, open or dismissed", async () => {
    const { expense, outcome, flagId } = await mismatch(orgId, "F10");
    const doc = { id: outcome.inboxItemId, amount: "150.00" };
    const target = { type: "expense" as const, id: expense.id };

    expect(
      await createFlag(
        dbHolder.current,
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        target,
        doc,
      ),
    ).toBe(flagId);

    await resolveFlag(orgId, flagId, "dismiss");

    expect(
      await createFlag(
        dbHolder.current,
        orgId,
        DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        target,
        doc,
      ),
    ).toBe(flagId);

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, outcome.inboxItemId));
    expect(flags).toHaveLength(1);
  });
});
