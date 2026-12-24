import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  expenseCategories,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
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
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import {
  draftKeyFor,
  identityFromFields,
  identityOfRow,
  linkDocumentToExpense,
  type Tx,
} from "@/lib/documents";
import {
  applyReconciled,
  type ApplyOptions,
  type ReconciledDoc,
  type WriteFailure,
} from "@/lib/documents/apply";
import * as reconcileModule from "@/lib/documents/reconcile";
import { insertDraftExpense, prepareDraftExpense } from "@/lib/expenses";

describe("applyReconciled", () => {
  let teardown: () => Promise<void>;
  let counter = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const identity = () =>
    identityFromFields(
      {
        direction: "purchase",
        partyTaxId: "EL123456789",
        partyName: "Supplier SA",
        number: "TPY 0012",
        issueDate: "2026-03-10",
        currency: "EUR",
        amount: "124.00",
        bookedVat: "24.00",
      },
      "GR",
    );

  /** A doc that inserts one 124.00 purchase expense and counts its hook calls. */
  async function makeDoc(
    orgId: string,
    over: Partial<ReconciledDoc> = {},
    unitPrice = "100.00",
  ): Promise<ReconciledDoc & { calls: { insert: number; link: number } }> {
    const prepared = await prepareDraftExpense(dbHolder.current, orgId, {
      contactId: "",
      expenseDate: "2026-03-10",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      supplierInvoiceNumber: "TPY 0012",
      contactName: "Supplier SA",
      contactVatNumber: "123456789",
      categoryId: "",
      description: "",
      notes: "",
      items: [
        {
          sortOrder: 0,
          name: "Item",
          description: "",
          quantity: "1",
          unitPrice,
          taxRate: "24",
        },
      ],
    });
    const calls = { insert: 0, link: 0 };
    return {
      entity: "expense",
      identity: identity(),
      insert: async (tx, key) => {
        calls.insert += 1;
        const { expense } = await insertDraftExpense(tx, orgId, prepared, {
          importIdempotencyKey: key,
        });
        return expense.id;
      },
      ...over,
      calls,
    };
  }

  const key = () => `K-${(counter += 1)}-${randomUUID()}`;
  const expenseRows = (orgId: string) =>
    db().select().from(expenses).where(eq(expenses.orgId, orgId));
  /** The result, with every field readable so a case can assert on it. */
  type Loose = { kind: string; id: string; replayed?: true; decision: unknown };
  const apply = async (
    orgId: string,
    doc: ReconciledDoc,
    o: Partial<ApplyOptions>,
  ) =>
    (await applyReconciled(dbHolder.current, orgId, doc, {
      idempotencyKey: key(),
      ...o,
    })) as Loose;

  /** An UNMATCHED purchase record with the same supplier, number and amount. */
  async function seedWaiting(
    orgId: string,
    over: Partial<typeof inboundDocuments.$inferInsert> = {},
  ): Promise<InboundDocument> {
    counter += 1;
    const [row] = await db()
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        direction: "purchase",
        externalRef: `W-${counter}`,
        counterpartyTaxId: "123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        bookedVat: "24.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: "TPY12",
        ...over,
      })
      .returning();
    return row;
  }

  async function seedOpenFlag(orgId: string, rowId: string) {
    await db().insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      inboundDocumentId: rowId,
    });
  }

  function failingDoc(
    base: ReconciledDoc,
    hook: "insert" | "link",
    failed: WriteFailure["failed"],
  ): ReconciledDoc {
    // Write first, so a rollback is visible: the failure must undo the write.
    return {
      ...base,
      [hook]: async (tx: Tx, arg: string) => {
        if (hook === "insert") await base.insert(tx, arg);
        else await tx.update(expenses).set({ description: "Touched" });
        return { failed };
      },
    };
  }

  const newOrg = () => seedOrg(db(), `apply-${(counter += 1)}-${randomUUID()}`);

  it("creates the expense on the first apply", async () => {
    const org = await newOrg();
    const K = key();
    const res = await apply(org, await makeDoc(org), { idempotencyKey: K });
    expect(res.kind).toBe("created");
    const rows = await expenseRows(org);
    expect(rows).toHaveLength(1);
    expect(rows[0].importIdempotencyKey).toBe(K);
  });

  it("replays the same key without inserting again", async () => {
    const org = await newOrg();
    const doc = await makeDoc(org);
    const K = key();
    const first = await apply(org, doc, { idempotencyKey: K });
    const again = await apply(org, doc, { idempotencyKey: K });
    expect(again).toMatchObject({ kind: "created", replayed: true });
    expect(again.id).toBe(first.id);
    expect(await expenseRows(org)).toHaveLength(1);
    expect(doc.calls.insert).toBe(1);
  });

  it("links to a stored candidate instead of inserting", async () => {
    const org = await newOrg();
    const doc = await makeDoc(org);
    const seeded = await seedExpense(db(), org);
    const res = await apply(org, doc, {});
    expect(res.kind).toBe("linked");
    expect(res.id).toBe(seeded.id);
    expect(await expenseRows(org)).toHaveLength(1);
    expect(doc.calls.insert).toBe(0);
  });

  it("returns a review and writes nothing", async () => {
    const org = await newOrg();
    const doc = await makeDoc(org);
    await seedExpense(db(), org);
    await seedExpense(db(), org);
    const res = await apply(org, doc, {});
    expect(res.kind).toBe("review");
    expect(await expenseRows(org)).toHaveLength(2);
    expect(doc.calls.insert).toBe(0);
  });

  it("reports changed when new was expected but a candidate exists", async () => {
    const org = await newOrg();
    const doc = await makeDoc(org);
    await seedExpense(db(), org);
    const res = await apply(org, doc, { expect: { kind: "new" } });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(1);
    expect(doc.calls.insert).toBe(0);
  });

  it("links when the expected link still holds", async () => {
    const org = await newOrg();
    const e1 = await seedExpense(db(), org);
    const res = await apply(org, await makeDoc(org), {
      expect: {
        kind: "link",
        target: { type: "expense", id: e1.id },
        via: "number_amount",
      },
    });
    expect(res.kind).toBe("linked");
    expect(res.id).toBe(e1.id);
    expect(await expenseRows(org)).toHaveLength(1);
  });

  it("returns the review when the expected review still holds", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    await seedExpense(db(), org);
    const first = await apply(org, await makeDoc(org), {});
    expect(first.kind).toBe("review");
    const res = await apply(org, await makeDoc(org), {
      expect: first.decision as ApplyOptions["expect"],
    });
    expect(res.kind).toBe("review");
    expect(await expenseRows(org)).toHaveLength(2);
  });

  it("rejects an expected decision with a pending target", async () => {
    const org = await newOrg();
    await expect(
      apply(org, await makeDoc(org), {
        expect: {
          kind: "link",
          target: { type: "pending", index: 0 },
          via: "uid",
        },
      }),
    ).rejects.toThrow(/pending/);
    expect(await expenseRows(org)).toHaveLength(0);
  });

  it("never takes another organisation's expense as a candidate", async () => {
    const orgA = await newOrg();
    const orgB = await newOrg();
    await seedExpense(db(), orgB);
    const res = await apply(orgA, await makeDoc(orgA), {});
    expect(res.kind).toBe("created");
    expect(await expenseRows(orgA)).toHaveLength(1);
    expect(await expenseRows(orgB)).toHaveLength(1);
  });

  it("resolve new writes without deciding", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    const spy = vi.spyOn(reconcileModule, "reconcileDocument");
    const res = await apply(org, await makeDoc(org), {
      resolve: { kind: "new" },
    });
    expect(res.kind).toBe("created");
    expect(await expenseRows(org)).toHaveLength(2);
    expect(spy).not.toHaveBeenCalled();
    // Control: without `resolve` the same spy does see the engine decide.
    await apply(await newOrg(), await makeDoc(org), {});
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("resolve link to an expense fills only its empty fields", async () => {
    const org = await newOrg();
    const empty = await seedExpense(db(), org, { description: null });
    const kept = await seedExpense(db(), org, { description: "Keep" });
    const link = (id: string) => ({
      kind: "link" as const,
      target: { type: "expense" as const, id },
    });
    const first = await apply(org, await makeDoc(org), {
      resolve: link(empty.id),
      fill: { description: "Hello" },
    });
    const second = await apply(org, await makeDoc(org), {
      resolve: link(kept.id),
      fill: { description: "New" },
    });
    expect(first).toMatchObject({ kind: "linked", id: empty.id });
    expect(second).toMatchObject({ kind: "linked", id: kept.id });
    const rows = await expenseRows(org);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === empty.id)?.description).toBe("Hello");
    expect(rows.find((r) => r.id === kept.id)?.description).toBe("Keep");
  });

  it("a link that fills empty fields marks the expense as updated, and only then", async () => {
    const org = await newOrg();
    const empty = await seedExpense(db(), org, { description: null });
    const kept = await seedExpense(db(), org, { description: "Keep" });
    const link = (id: string) => ({
      kind: "link" as const,
      target: { type: "expense" as const, id },
    });
    await apply(org, await makeDoc(org), {
      resolve: link(empty.id),
      fill: { description: "Hello" },
    });
    await apply(org, await makeDoc(org), {
      resolve: link(kept.id),
      fill: { description: "New" },
    });
    const rows = await expenseRows(org);
    const after = (id: string) => rows.find((r) => r.id === id)!.updatedAt;
    expect(after(empty.id).getTime()).toBeGreaterThan(
      empty.updatedAt.getTime(),
    );
    expect(after(kept.id).getTime()).toBe(kept.updatedAt.getTime());
  });

  it("resolve link to a missing expense is changed", async () => {
    const org = await newOrg();
    const res = await apply(org, await makeDoc(org), {
      resolve: { kind: "link", target: { type: "expense", id: randomUUID() } },
    });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(0);
  });

  it("resolve link to another organisation's expense is changed", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const foreign = await seedExpense(db(), other, { description: null });
    const res = await apply(org, await makeDoc(org), {
      resolve: { kind: "link", target: { type: "expense", id: foreign.id } },
      fill: { description: "Hello" },
    });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(0);
    const rows = await expenseRows(other);
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toBeNull();
  });

  it("expect review with a resolve outside its candidates is changed", async () => {
    const org = await newOrg();
    await seedExpense(db(), org);
    await seedExpense(db(), org);
    const far = await seedExpense(db(), org, {
      contactVatNumber: "999999999",
      supplierInvoiceNumber: "ZZ1",
      expenseDate: "2025-01-01",
    });
    const first = await apply(org, await makeDoc(org), {});
    expect(first.kind).toBe("review");
    const res = await apply(org, await makeDoc(org), {
      expect: first.decision as ApplyOptions["expect"],
      resolve: { kind: "link", target: { type: "expense", id: far.id } },
    });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(3);
  });

  it("resolve link to a waiting record writes the expense and links it", async () => {
    const org = await newOrg();
    const w = await seedWaiting(org);
    const res = await apply(org, await makeDoc(org), {
      resolve: { kind: "link", target: { type: "source", id: w.id } },
    });
    expect(res.kind).toBe("created");
    expect(await expenseRows(org)).toHaveLength(1);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, w.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.linkMethod).toBe(INBOUND_DOCUMENT_LINK_METHOD.NEW);
    expect(row.matchedExpenseId).toBe(res.id);
  });

  it.each([
    ["another total", { amount: "130.00" }],
    ["other VAT", { bookedVat: "10.00" }],
  ])(
    "a waiting record with %s is not linked: it stays waiting",
    async (_n, over) => {
      const org = await newOrg();
      const w = await seedWaiting(org, over);
      const res = await apply(org, await makeDoc(org), {
        resolve: { kind: "link", target: { type: "source", id: w.id } },
      });
      expect(res.kind).toBe("created");
      expect(await expenseRows(org)).toHaveLength(1);
      const [row] = await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, w.id));
      expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
      expect(row.matchedExpenseId).toBeNull();
    },
  );

  it("resolve link to a flagged waiting record is changed", async () => {
    const org = await newOrg();
    const w = await seedWaiting(org);
    await seedOpenFlag(org, w.id);
    const res = await apply(org, await makeDoc(org), {
      resolve: { kind: "link", target: { type: "source", id: w.id } },
    });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(0);
    const [row] = await db()
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, w.id));
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.UNMATCHED);
  });

  it("a waiting record matched during the insert is changed and leaves nothing", async () => {
    const org = await newOrg();
    const w = await seedWaiting(org);
    const base = await makeDoc(org);
    const doc: ReconciledDoc = {
      ...base,
      insert: async (tx, k) => {
        const id = await base.insert(tx, k);
        if (typeof id !== "string") return id;
        await tx
          .update(inboundDocuments)
          .set({ status: INBOUND_DOCUMENT_STATUS.MATCHED })
          .where(eq(inboundDocuments.id, w.id));
        return id;
      },
    };
    const res = await apply(org, doc, {
      resolve: { kind: "link", target: { type: "source", id: w.id } },
    });
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(0);
  });

  it("refuses a fill category of another organisation", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const [cat] = await db()
      .insert(expenseCategories)
      .values({
        orgId: other,
        groupCode: "other",
        code: "other",
        name: "Other",
      })
      .returning();
    const e1 = await seedExpense(db(), org);
    await expect(
      apply(org, await makeDoc(org), {
        resolve: { kind: "link", target: { type: "expense", id: e1.id } },
        fill: { categoryId: cat.id },
      }),
    ).rejects.toThrow();
    expect((await expenseRows(org))[0].categoryId).toBeNull();
  });

  it("throws for an invoice target", async () => {
    const org = await newOrg();
    await expect(
      apply(org, await makeDoc(org), {
        resolve: {
          kind: "link",
          target: { type: "invoice", id: randomUUID() },
        },
      }),
    ).rejects.toThrow(/invoice/);
    expect(await expenseRows(org)).toHaveLength(0);
  });

  it("a retried link to a waiting record replays", async () => {
    const org = await newOrg();
    const w = await seedWaiting(org);
    const K = key();
    const options = {
      idempotencyKey: K,
      resolve: {
        kind: "link" as const,
        target: { type: "source" as const, id: w.id },
      },
    };
    const first = await apply(org, await makeDoc(org), options);
    const again = await apply(org, await makeDoc(org), options);
    expect(first.kind).toBe("created");
    expect(again).toMatchObject({
      kind: "created",
      id: first.id,
      replayed: true,
    });
    expect(await expenseRows(org)).toHaveLength(1);
  });

  it("a lost insert is changed and leaves nothing", async () => {
    const org = await newOrg();
    const res = await apply(
      org,
      failingDoc(await makeDoc(org), "insert", "lost"),
      {},
    );
    expect(res.kind).toBe("changed");
    expect(await expenseRows(org)).toHaveLength(0);
  });

  it("a link that differs becomes a review of the target", async () => {
    const org = await newOrg();
    const e1 = await seedExpense(db(), org);
    const res = await apply(
      org,
      failingDoc(await makeDoc(org), "link", "amount_differs"),
      { resolve: { kind: "link", target: { type: "expense", id: e1.id } } },
    );
    expect(res.kind).toBe("review");
    expect(await expenseRows(org)).toHaveLength(1);
    expect((await expenseRows(org))[0].description).not.toBe("Touched");
    expect(res.decision).toMatchObject({
      reason: "values_differ",
      candidates: [{ type: "expense", id: e1.id }],
    });
  });

  describe("a failed write is reviewed with the real differences", () => {
    const bigger = (o: ReconciledDoc): ReconciledDoc => ({
      ...o,
      identity: identityFromFields(
        {
          direction: "purchase",
          partyTaxId: "EL123456789",
          partyName: "Supplier SA",
          number: "TPY 0012",
          issueDate: "2026-03-10",
          currency: "EUR",
          amount: "150.00",
          bookedVat: "30.00",
        },
        "GR",
      ),
    });
    /** An insert that writes, then fails; `expenseId` names the keyed expense. */
    const insertFailing = (
      base: ReconciledDoc,
      expenseId?: string,
    ): ReconciledDoc => ({
      ...base,
      insert: async (tx, k) => {
        await base.insert(tx, k);
        return { failed: "amount_differs", expenseId };
      },
    });
    const resolveNew = { resolve: { kind: "new" } } as const;

    it("A-1 a link that differs lists the amount and VAT differences only", async () => {
      const org = await newOrg();
      const e1 = await seedExpense(db(), org);
      const res = await apply(
        org,
        failingDoc(bigger(await makeDoc(org)), "link", "amount_differs"),
        { resolve: { kind: "link", target: { type: "expense", id: e1.id } } },
      );
      expect(res.decision).toMatchObject({
        reason: "values_differ",
        candidates: [{ type: "expense", id: e1.id }],
        differences: [
          { field: "amount", ours: "124.00", theirs: "150.00" },
          { field: "vat", ours: "24.00", theirs: "30.00" },
        ],
      });
      expect(await expenseRows(org)).toHaveLength(1);
    });

    it("A-2 an insert that names the keyed expense gets the same review", async () => {
      const org = await newOrg();
      const e1 = await seedExpense(db(), org);
      const res = await apply(
        org,
        insertFailing(bigger(await makeDoc(org)), e1.id),
        resolveNew,
      );
      expect(res.decision).toMatchObject({
        candidates: [{ type: "expense", id: e1.id }],
        differences: [
          { field: "amount", ours: "124.00", theirs: "150.00" },
          { field: "vat", ours: "24.00", theirs: "30.00" },
        ],
      });
      expect(await expenseRows(org)).toHaveLength(1);
    });

    it("A-3 a fresh draft has no candidate and no differences", async () => {
      const org = await newOrg();
      const res = await apply(
        org,
        insertFailing(await makeDoc(org)),
        resolveNew,
      );
      expect(res.decision).toMatchObject({
        candidates: [],
        differences: [],
      });
      expect(await expenseRows(org)).toHaveLength(0);
    });

    it("A-4 an expense of another organisation is no candidate and is not read", async () => {
      const org = await newOrg();
      const other = await newOrg();
      const foreign = await seedExpense(db(), other);
      const res = await apply(
        org,
        insertFailing(bigger(await makeDoc(org)), foreign.id),
        resolveNew,
      );
      expect(res.decision).toMatchObject({ candidates: [], differences: [] });
      expect(await expenseRows(other)).toHaveLength(1);
    });

    it("A-5 a waiting record names itself and has no differences", async () => {
      const org = await newOrg();
      const w = await seedWaiting(org);
      const res = await apply(org, insertFailing(bigger(await makeDoc(org))), {
        resolve: { kind: "link", target: { type: "source", id: w.id } },
      });
      expect(res.decision).toMatchObject({
        candidates: [{ type: "source", id: w.id }],
        differences: [],
      });
      expect(await expenseRows(org)).toHaveLength(0);
    });
  });

  it("a resolve link skips the replay", async () => {
    const org = await newOrg();
    const K = key();
    const first = await apply(org, await makeDoc(org), { idempotencyKey: K });
    expect(first.kind).toBe("created");
    const e1 = await seedExpense(db(), org, {
      contactVatNumber: "999999999",
      supplierInvoiceNumber: "ZZ1",
    });
    const res = await apply(org, await makeDoc(org), {
      idempotencyKey: K,
      resolve: { kind: "link", target: { type: "expense", id: e1.id } },
    });
    expect(res).toMatchObject({ kind: "linked", id: e1.id });
    expect(res.replayed).toBeUndefined();
    expect(await expenseRows(org)).toHaveLength(2);
  });

  describe("a second MARK of one UID, under the real draft key", () => {
    /** A doc for a stored row: insert and link write the row's link too. */
    async function docFor(
      org: string,
      row: InboundDocument,
      unitPrice?: string,
    ) {
      const base = await makeDoc(org, {}, unitPrice);
      const linkRow = async (tx: Tx, id: string, method: string) =>
        (await linkDocumentToExpense(tx, org, row, id, method))
          ? id
          : { failed: "lost" as const };
      return {
        ...base,
        identity: identityOfRow(row),
        insert: async (tx: Tx, k: string) => {
          const id = await base.insert(tx, k);
          return typeof id === "string"
            ? linkRow(tx, id, INBOUND_DOCUMENT_LINK_METHOD.NEW)
            : id;
        },
        link: async (tx: Tx, id: string) => {
          const [e] = await tx
            .select({ total: expenses.total })
            .from(expenses)
            .where(eq(expenses.id, id));
          if (Number(row.amount) !== Number(e.total)) {
            return { failed: "amount_differs" as const };
          }
          return linkRow(tx, id, INBOUND_DOCUMENT_LINK_METHOD.UID);
        },
      };
    }
    const opts = (row: InboundDocument): Partial<ApplyOptions> => ({
      idempotencyKey: draftKeyFor(row),
    });
    const rowOf = async (id: string) =>
      (
        await db()
          .select()
          .from(inboundDocuments)
          .where(eq(inboundDocuments.id, id))
      )[0];

    it("links the second record when the total is the same", async () => {
      const org = await newOrg();
      const a = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-A",
      });
      const first = await apply(org, await docFor(org, a), opts(a));
      const b = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-B",
      });
      expect(draftKeyFor(b)).toBe(draftKeyFor(a));
      const second = await apply(org, await docFor(org, b), opts(b));

      expect(second).toMatchObject({ kind: "linked", id: first.id });
      expect(second.replayed).toBeUndefined();
      const stored = await rowOf(b.id);
      expect(stored.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
      expect(stored.matchedExpenseId).toBe(first.id);
      expect(await expenseRows(org)).toHaveLength(1);
    });

    it("reviews the second record when the total differs, never a silent replay", async () => {
      const org = await newOrg();
      const a = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-A",
      });
      await apply(org, await docFor(org, a), opts(a));
      const b = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-B",
        amount: "130.00",
        bookedVat: "25.16",
      });
      const second = await apply(org, await docFor(org, b), opts(b));

      expect(second.kind).toBe("review");
      expect(second.replayed).toBeUndefined();
      expect((await rowOf(b.id)).status).toBe(
        INBOUND_DOCUMENT_STATUS.UNMATCHED,
      );
      expect(await expenseRows(org)).toHaveLength(1);
    });

    it("links a third record to the expense of its own total, and reviews another total", async () => {
      const org = await newOrg();
      const uid = { sourceUid: "UID-X" };
      const a = await seedWaiting(org, { ...uid, externalRef: "M-A" });
      const first = await apply(org, await docFor(org, a), opts(a));
      const c = await seedWaiting(org, {
        ...uid,
        externalRef: "M-C",
        amount: "186.00",
        bookedVat: "36.00",
      });
      // "Not a duplicate": the 186 record books its own expense.
      const own = await apply(org, await docFor(org, c, "150.00"), {
        idempotencyKey: draftKeyFor(c, { own: true }),
        resolve: { kind: "new" },
      });
      expect(own.id).not.toBe(first.id);

      const d = await seedWaiting(org, {
        ...uid,
        externalRef: "M-D",
        amount: "186.00",
        bookedVat: "36.00",
      });
      const third = await apply(org, await docFor(org, d, "150.00"), opts(d));
      expect(third).toMatchObject({ kind: "linked", id: own.id });
      expect((await rowOf(d.id)).matchedExpenseId).toBe(own.id);
      const flags = await db()
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, org));
      expect(flags).toHaveLength(0);

      const e = await seedWaiting(org, {
        ...uid,
        externalRef: "M-E",
        amount: "200.00",
        bookedVat: "38.71",
      });
      const other = await apply(org, await docFor(org, e), opts(e));
      expect(other.kind).toBe("review");
      expect(
        (other.decision as { differences: unknown[] }).differences.length,
      ).toBeGreaterThan(0);
      expect(await expenseRows(org)).toHaveLength(2);
    });

    it("replays a double resolve new of one stored row under its own key", async () => {
      const org = await newOrg();
      const a = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-A",
      });
      const o: Partial<ApplyOptions> = {
        idempotencyKey: draftKeyFor(a, { own: true }),
        resolve: { kind: "new" },
      };
      const first = await apply(org, await docFor(org, a), o);
      const second = await apply(org, await docFor(org, a), o);

      expect(first.kind).toBe("created");
      expect(second).toMatchObject({
        kind: "created",
        id: first.id,
        replayed: true,
      });
      expect(await expenseRows(org)).toHaveLength(1);
      const stored = await rowOf(a.id);
      expect(stored.matchedExpenseId).toBe(first.id);
      expect(stored.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    });

    it("still replays a retry of the row that booked the expense", async () => {
      const org = await newOrg();
      const a = await seedWaiting(org, {
        sourceUid: "UID-X",
        externalRef: "M-A",
      });
      const first = await apply(org, await docFor(org, a), opts(a));
      const retry = await apply(
        org,
        await docFor(org, await rowOf(a.id)),
        opts(a),
      );
      expect(retry).toMatchObject({
        kind: "created",
        id: first.id,
        replayed: true,
      });
    });
  });

  it("rolls back when the insert throws after writing", async () => {
    const org = await newOrg();
    const base = await makeDoc(org);
    const doc: ReconciledDoc = {
      ...base,
      insert: async (tx, k) => {
        await base.insert(tx, k);
        throw new Error("boom");
      },
    };
    await expect(apply(org, doc, {})).rejects.toThrow("boom");
    expect(await expenseRows(org)).toHaveLength(0);
  });
});
