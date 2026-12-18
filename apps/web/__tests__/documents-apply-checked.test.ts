import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { applyChecked, releaseSourceRecords, type Tx } from "@/lib/documents";
import { typedDoc, typedIdentity } from "@/app/(app)/expenses/typed-expense";
import { prepareDraftExpense } from "@/lib/expenses";

describe("applyChecked", () => {
  let teardown: () => Promise<void>;
  let n = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const newOrg = () => seedOrg(db(), `checked-${(n += 1)}-${randomUUID()}`);

  /** What a person types: 100.00 + 24% VAT = 124.00, number TPY12, tax ID 123456789. */
  const typed = (
    org: string,
    over: {
      number?: string;
      unitPrice?: string;
      taxId?: string;
      name?: string;
    } = {},
  ) =>
    prepareDraftExpense(org, {
      categoryId: "",
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: over.number ?? "TPY12",
      contactName: over.name ?? "Supplier SA",
      contactVatNumber: over.taxId ?? "123456789",
      paymentDate: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: "Item",
          description: "",
          quantity: "1",
          unitPrice: over.unitPrice ?? "100.00",
          taxRate: "24.00",
        },
      ],
    });

  const check = async (
    org: string,
    attemptId: string,
    separate = false,
    prepared?: Awaited<ReturnType<typeof typed>>,
  ) => {
    const p = prepared ?? (await typed(org));
    return applyChecked(org, typedDoc(org, p, "GR"), {
      idempotencyKey: `form:${attemptId}`,
      separate,
    });
  };

  const expensesOf = (org: string) =>
    db().select().from(expenses).where(eq(expenses.orgId, org));

  it("saves a document nobody has, under the form's key", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const result = await check(org, id);
    expect(result).toMatchObject({ kind: "saved", replayed: false });
    const [row] = await expensesOf(org);
    expect(row.importIdempotencyKey).toBe(`form:${id}`);
    expect(row.source).toBe("manual");
    expect(row.supplierInvoiceNumber).toBe("TPY12");
  });

  it("returns the booked expense of the same document and saves nothing", async () => {
    const org = await newOrg();
    const booked = await seedExpense(db(), org);
    const result = await check(org, randomUUID());
    expect(result).toMatchObject({
      kind: "existing",
      decision: { kind: "link", target: { type: "expense", id: booked.id } },
    });
    const rows = await expensesOf(org);
    expect(rows).toHaveLength(1);
    expect(rows[0].importIdempotencyKey).toBeNull();
  });

  it("reviews the same number with another total, and names the amount", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    const prepared = await typed(org, { unitPrice: "200.00" });
    const result = await check(org, randomUUID(), false, prepared);
    expect(result.kind).toBe("existing");
    if (result.kind !== "existing") return;
    expect(result.decision.kind).toBe("review");
    if (result.decision.kind !== "review") return;
    expect(result.decision.differences.map((d) => d.field)).toContain("amount");
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("saves the expense and links the waiting record when their values agree", async () => {
    const org = await newOrg();
    const waiting = await storedRow(db(), org);
    const result = await check(org, randomUUID());
    expect(result.kind).toBe("saved");
    if (result.kind !== "saved") return;
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.matchedExpenseId).toBe(result.id);
    expect(row.linkMethod).toBe(INBOUND_DOCUMENT_LINK_METHOD.NEW);
  });

  it("shows a review and saves nothing when the waiting record books other VAT", async () => {
    const org = await newOrg();
    const waiting = await storedRow(db(), org, { bookedVat: "10.00" });
    const result = await check(org, randomUUID());
    expect(result).toMatchObject({
      kind: "existing",
      decision: { kind: "review" },
    });
    expect(await expensesOf(org)).toHaveLength(0);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, waiting.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("returns the same expense for the same attempt, one after the other", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const first = await check(org, id);
    const second = await check(org, id);
    expect(first).toMatchObject({ kind: "saved", replayed: false });
    expect(second).toMatchObject({ kind: "saved", replayed: true });
    expect(second.kind === "saved" && first.kind === "saved" && second.id).toBe(
      first.kind === "saved" && first.id,
    );
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("replays by key before it decides: the saved expense is no match for itself", async () => {
    const org = await newOrg();
    const id = randomUUID();
    await check(org, id);
    // The saved expense now matches the typed document: only the replay saves the panel.
    const again = await check(org, id);
    expect(again).toMatchObject({ kind: "saved", replayed: true });
  });

  it("makes one expense when the same attempt runs twice at once", async () => {
    const org = await newOrg();
    const id = randomUUID();
    const results = await Promise.all([check(org, id), check(org, id)]);
    expect(results.filter((r) => r.kind === "saved")).toHaveLength(2);
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("lets one of two tabs save and shows the other the expense", async () => {
    const org = await newOrg();
    const results = await Promise.all([
      check(org, randomUUID()),
      check(org, randomUUID()),
    ]);
    const saved = results.filter((r) => r.kind === "saved");
    const existing = results.filter((r) => r.kind === "existing");
    expect(saved).toHaveLength(1);
    expect(existing).toHaveLength(1);
    const [row] = await expensesOf(org);
    expect(existing[0]).toMatchObject({
      decision: { kind: "link", target: { type: "expense", id: row.id } },
    });
  });

  it("saves a separate expense although one matches, once per attempt", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    const id = randomUUID();
    const first = await check(org, id, true);
    const second = await check(org, id, true);
    expect(first).toMatchObject({ kind: "saved", replayed: false });
    expect(second).toMatchObject({ kind: "saved", replayed: true });
    expect(await expensesOf(org)).toHaveLength(2);
  });

  it("saves a document with neither number nor tax ID", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    const prepared = await typed(org, { number: "", taxId: "", name: "" });
    const result = await check(org, randomUUID(), false, prepared);
    expect(result.kind).toBe("saved");
  });

  it("saves a document with the same tax ID and no number, near an older one", async () => {
    const org = await newOrg();
    await seedExpense(db(), org, { supplierInvoiceNumber: null });
    const prepared = await typed(org, { number: "" });
    const result = await check(org, randomUUID(), false, prepared);
    expect(result.kind).toBe("saved");
  });

  it("does not replay another organisation's attempt", async () => {
    const orgA = await newOrg();
    const orgB = await newOrg();
    const id = randomUUID();
    await check(orgA, id);
    const result = await check(orgB, id);
    expect(result).toMatchObject({ kind: "saved", replayed: false });
    expect(await expensesOf(orgB)).toHaveLength(1);
  });

  it("builds the identity as the engine compares it", async () => {
    const org = await newOrg();
    const identity = typedIdentity(await typed(org), "GR");
    expect(identity).toMatchObject({
      direction: "purchase",
      docType: "invoice",
      number: "TPY12",
      issueDate: "2026-03-10",
      currency: "EUR",
      amount: "124.00",
      bookedVat: "24.00",
    });
    expect(identity.partyTaxId).not.toBe("");
  });

  it("makes a negative total a credit note", async () => {
    const org = await newOrg();
    const prepared = await typed(org);
    const negative = {
      ...prepared,
      totals: { ...prepared.totals, total: "-12.00" },
    };
    const identity = typedIdentity(negative, "GR");
    expect(identity.docType).toBe("credit_note");
    expect(identity.amount).toBe("12.00");
  });

  describe("releaseSourceRecords", () => {
    it("puts a record linked to a deleted expense back to waiting", async () => {
      const org = await newOrg();
      const waiting = await storedRow(db(), org);
      const result = await check(org, randomUUID());
      if (result.kind !== "saved") throw new Error("not saved");
      await db().transaction(async (tx) => {
        await releaseSourceRecords(tx as unknown as Tx, org, result.id);
        await tx
          .delete(expenses)
          .where(and(eq(expenses.id, result.id), eq(expenses.orgId, org)));
      });
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, waiting.id));
      expect(row).toMatchObject({
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
        matchedExpenseId: null,
        linkMethod: null,
      });
      // A later typed save links it again.
      const again = await check(org, randomUUID());
      expect(again.kind).toBe("saved");
      const [linked] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, waiting.id));
      expect(linked.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    });

    it("leaves the records of another organisation alone", async () => {
      const orgA = await newOrg();
      const orgB = await newOrg();
      const mine = await seedExpense(db(), orgA);
      const [theirs] = await db()
        .insert(inboundDocuments)
        .values({
          ...(await storedRow(db(), orgB)),
          id: randomUUID(),
          externalRef: `X-${randomUUID()}`,
          status: INBOUND_DOCUMENT_STATUS.MATCHED,
          matchedExpenseId: mine.id,
        })
        .returning();
      await db().transaction((tx) =>
        releaseSourceRecords(tx as unknown as Tx, orgA, mine.id),
      );
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, theirs.id));
      expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    });
  });
});
