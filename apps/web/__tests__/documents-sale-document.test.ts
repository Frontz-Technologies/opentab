import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  documentFlags,
  documents,
  inboundDocuments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";
import { asApp, createDocument } from "./books/writer-fixtures";
import {
  saleRow,
  seedCreditNote,
  seedFlag,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: serialReentrantLock(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The capability executor opens its tenant scope through tenancy's inOrg;
// point it at this file's own database, like capabilities/documents-sale.test.ts.
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      dbHolder.current.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});

import {
  describeExceptions,
  listExceptions,
  labelTargets,
} from "@/lib/documents";
import { resolveFlag } from "@/lib/documents/flags";
import {
  buildContext,
  createExecutor,
  defineRegistry,
} from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import {
  isAmountLocked,
  hasOpenAmountMismatch,
} from "@/lib/documents/amount-lock";
import {
  linkDocumentToCreditNote,
  linkDocumentToInvoice,
} from "@/lib/documents/link";
import { flagDocumentSlots } from "@/lib/documents/flag-documents";
import { findSubmittedInvoice } from "@/lib/documents/match";
import { identityOfRow } from "@/lib/documents/identity";
import { loadSaleCandidates } from "@/lib/documents/sale-candidates";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import { settleSale } from "@/lib/documents/settle-sale";

const SALES: Kind[] = ["invoice", "credit_note"];
const ALL: Kind[] = ["invoice", "credit_note", "bill", "supplier_credit"];
const MARK = "400001234567890";

let db: TestDatabase;
let teardown: () => Promise<void>;
let n = 0;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => {
  await teardown();
});

/** Two organisations: `a` holds the business, `b` another one that must never show through. */
async function twoOrgs() {
  n += 1;
  return {
    a: await seedOrg(db, `sale-doc-a-${n}`),
    b: await seedOrg(db, `sale-doc-b-${n}`),
  };
}

/** Runs `fn` as opentab_app in the org; code that reads the shared db sees the same transaction. */
function inOrg<T>(org: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  return asApp(db, org, async (tx) => {
    const before = dbHolder.current;
    dbHolder.current = tx as unknown as TestDatabase;
    try {
      return await fn(tx);
    } finally {
      dbHolder.current = before;
    }
  });
}

const submit = (
  orgId: string,
  target: { invoiceId?: string; documentId?: string; creditNoteId?: string },
  externalId = MARK,
) =>
  db.insert(countryIntegrationSubmissions).values({
    orgId,
    countryCode: "GR",
    kind: "mydata",
    externalId,
    ...target,
  });

const CAP_USER = "33333333-3333-4333-8333-333333333333";
const execute = createExecutor(
  defineRegistry(
    documentArea.entities,
    documentKindCapabilities("invoice", { surfaces: ["web"] }) as never,
  ),
);
/** Runs one invoice capability as a member of `orgId`, over this file's db. */
const runCap = (name: string, input: unknown, orgId: string) =>
  execute(
    name,
    input,
    buildContext({
      principal: { orgId, userId: CAP_USER, role: "member", demo: false },
      countryCode: "GR",
      baseCurrency: "EUR",
      locale: "en",
      timeZone: "UTC",
      now: () => new Date("2026-07-15T12:00:00Z"),
      db: db as unknown as Db,
    }),
  );

type CapError = {
  code: string;
  message: string;
  issues?: { path: string; message: string }[];
};
const errorOf = (r: Awaited<ReturnType<typeof runCap>>): CapError =>
  (r as { error: CapError }).error;

describe("sales on document: the gate", () => {
  it("invoices and credit notes are on, purchases are off", () => {
    expect(DOCUMENT_READ_KINDS).toEqual(["invoice", "credit_note"]);
  });

  it("closed: a sale only in document is no candidate, no submission, no lock, no label", async () => {
    const { a, b } = await twoOrgs();
    const id = await seedSaleDocument(db, a, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    await submit(a, { documentId: id });
    const row = await saleRow(db, a);
    await inOrg(a, async (tx) => {
      expect(
        await loadSaleCandidates(tx, a, identityOfRow(row), "GR", []),
      ).toEqual([]);
      expect(await findSubmittedInvoice(tx, a, MARK, [])).toBeNull();
      expect(await isAmountLocked(a, { invoiceId: id }, tx, [])).toBe(false);
      expect(
        await linkDocumentToInvoice(
          tx,
          a,
          row.id,
          id,
          "number_amount",
          undefined,
          [],
        ),
      ).toBe("lost");
    });
    // Nothing was linked.
    const [after] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after).toMatchObject({ documentId: null, status: 1 });
  });

  it("closed: only the old tables answer, though a matching document exists", async () => {
    const { a } = await twoOrgs();
    const inv = await seedInvoice(db, a);
    await seedCreditNote(db, a, { creditNoteNumber: "A 0041" });
    await seedSaleDocument(db, a, {
      number: "A 0040",
      issueDate: "2026-03-11",
    });
    await seedSaleDocument(db, a, { kind: "credit_note", number: "A 0041" });
    await submit(a, { invoiceId: inv.id });
    const row = await saleRow(db, a);
    const credit = await saleRow(db, a, {
      kind: "credit_note",
      documentNumber: "A 0041",
      documentNumberNormalized: "A41",
      bareNumber: "0041",
    });
    await inOrg(a, async (tx) => {
      for (const r of [row, credit]) {
        const closed = await loadSaleCandidates(
          tx,
          a,
          identityOfRow(r),
          "GR",
          [],
        );
        expect(closed).toHaveLength(1);
        expect(closed.some((c) => "document" in c.target)).toBe(false);
        expect(
          await loadSaleCandidates(tx, a, identityOfRow(r), "GR", []),
        ).toEqual(closed);
        const open = await loadSaleCandidates(
          tx,
          a,
          identityOfRow(r),
          "GR",
          SALES,
        );
        expect(open).toHaveLength(2);
        expect(open.filter((c) => "document" in c.target)).toHaveLength(1);
      }
      expect(await findSubmittedInvoice(tx, a, MARK, [])).toBe(inv.id);
      expect(await findSubmittedInvoice(tx, a, MARK, SALES)).toBe(inv.id);
      expect(
        await loadSaleCandidates(tx, a, identityOfRow(row), "GR", []),
      ).toHaveLength(1);
    });
  });
});

describe("sales on document: the same business gives the same answers", () => {
  it("candidates: same identity, number match, client within the window", async () => {
    const { a, b } = await twoOrgs();
    await seedInvoice(db, a);
    await seedInvoice(db, a, { invoiceNumber: null, issueDate: "2026-03-12" });
    await seedSaleDocument(db, b);
    const row = await saleRow(db, a);
    const oldOnes = await inOrg(a, (tx) =>
      loadSaleCandidates(tx, a, identityOfRow(row), "GR", []),
    );
    const [orgDoc] = await twoOrgs().then(async ({ a: c }) => {
      await seedSaleDocument(db, c);
      await seedSaleDocument(db, c, {
        number: null,
        status: "draft",
        issueDate: "2026-03-12",
      });
      const r = await saleRow(db, c);
      return [
        await inOrg(c, (tx) =>
          loadSaleCandidates(tx, c, identityOfRow(r), "GR", SALES),
        ),
      ];
    });
    expect(oldOnes).toHaveLength(2);
    expect(orgDoc.map((c) => c.identity)).toEqual(
      oldOnes.map((c) => c.identity),
    );
    expect(orgDoc.every((c) => "document" in c.target)).toBe(true);
    // Another organisation's document is never a candidate.
    expect(
      await inOrg(a, (tx) =>
        loadSaleCandidates(tx, a, identityOfRow(row), "GR", SALES),
      ),
    ).toHaveLength(2);
  });

  it("candidates: a void invoice is cancelled, a void external credit note and a deleted draft are none", async () => {
    const { a } = await twoOrgs();
    await seedSaleDocument(db, a, { status: "void" });
    await seedSaleDocument(db, a, {
      kind: "credit_note",
      issuer: "external",
      origin: "integration",
      integration: "mydata",
      status: "void",
    });
    await seedSaleDocument(db, a, {
      number: null,
      status: "draft",
      deletedAt: new Date(),
      issueDate: "2026-03-11",
    });
    const inv = await saleRow(db, a);
    const cn = await saleRow(db, a, { kind: "credit_note" });
    const found = await inOrg(a, (tx) =>
      loadSaleCandidates(tx, a, identityOfRow(inv), "GR", SALES),
    );
    expect(found.map((c) => c.identity.cancelled)).toEqual([true]);
    expect(
      await inOrg(a, (tx) =>
        loadSaleCandidates(tx, a, identityOfRow(cn), "GR", SALES),
      ),
    ).toEqual([]);
  });

  it("submission: found by MARK, never from another organisation, a credit note or no MARK", async () => {
    const { a, b } = await twoOrgs();
    const id = await seedSaleDocument(db, a);
    const credit = await seedSaleDocument(db, a, {
      kind: "credit_note",
      number: "A 0041",
    });
    const other = await seedSaleDocument(db, b);
    await submit(a, { documentId: id });
    await submit(a, { documentId: credit }, "400000000000001");
    await submit(b, { documentId: other }, "400000000000002");
    await inOrg(a, async (tx) => {
      expect(await findSubmittedInvoice(tx, a, MARK, SALES)).toBe(id);
      expect(
        await findSubmittedInvoice(tx, a, "400000000000001", SALES),
      ).toBeNull();
      expect(
        await findSubmittedInvoice(tx, a, "400000000000002", SALES),
      ).toBeNull();
      expect(await findSubmittedInvoice(tx, a, null, SALES)).toBeNull();
      expect(await findSubmittedInvoice(tx, a, MARK, [])).toBeNull();
    });
  });

  it("link: old and new agree on linked, repeat, lost, differs and cancelled", async () => {
    const { a, b } = await twoOrgs();
    const inv = await seedInvoice(db, a);
    const doc = await seedSaleDocument(db, a);
    const foreign = await seedSaleDocument(db, b);
    const voided = await seedSaleDocument(db, a, {
      number: "A 0050",
      status: "void",
    });
    const link = (
      rowId: string,
      id: string,
      agrees?: (s: { total: string; cancelled: boolean }) => boolean,
      kinds: readonly Kind[] = SALES,
    ) =>
      inOrg(a, (tx) =>
        linkDocumentToInvoice(
          tx,
          a,
          rowId,
          id,
          "number_amount",
          agrees as never,
          kinds,
        ),
      );
    const [r1, r2, r3, r4] = await Promise.all(
      [0, 1, 2, 3].map(() => saleRow(db, a)),
    );
    // Same answers from old and new.
    expect(await link(r1.id, inv.id, undefined, [])).toBe("linked");
    expect(await link(r2.id, doc)).toBe("linked");
    const [linkedRow] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, r2.id));
    expect(linkedRow).toMatchObject({
      documentId: doc,
      matchedInvoiceId: null,
      status: 2,
      linkMethod: "number_amount",
    });
    expect(await link(r2.id, doc)).toBe("linked"); // a repeat is not a failure
    expect(await link(r2.id, voided)).toBe("lost"); // already linked elsewhere
    expect(await link(r3.id, foreign)).toBe("lost"); // another organisation
    expect(await link(r3.id, crypto.randomUUID())).toBe("lost");
    expect(await link(r3.id, doc, (s) => s.total === "125.00")).toBe("differs");
    expect(await link(r3.id, voided, (s) => !s.cancelled)).toBe("differs");
    const [untouched] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, r3.id));
    expect(untouched).toMatchObject({ documentId: null, status: 1 });
    // An ignored row is not claimed.
    await db
      .update(inboundDocuments)
      .set({ status: 3 })
      .where(eq(inboundDocuments.id, r4.id));
    expect(await link(r4.id, doc)).toBe("lost");
  });

  it("link: a credit note links to a credit note document only", async () => {
    const { a } = await twoOrgs();
    const cn = await seedSaleDocument(db, a, { kind: "credit_note" });
    const inv = await seedSaleDocument(db, a);
    const row = await saleRow(db, a, { kind: "credit_note" });
    const go = (id: string) =>
      inOrg(a, (tx) =>
        linkDocumentToCreditNote(tx, a, row.id, id, "mark", undefined, SALES),
      );
    expect(await go(inv)).toBe("lost");
    expect(await go(cn)).toBe("linked");
  });

  it("amount lock: an invoice issued elsewhere is locked, one issued here and another organisation's are not", async () => {
    const { a, b } = await twoOrgs();
    const ext = await seedSaleDocument(db, a, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const own = await seedSaleDocument(db, a, { number: "A 0041" });
    const foreign = await seedSaleDocument(db, b, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    await inOrg(a, async (tx) => {
      expect(await isAmountLocked(a, { invoiceId: ext }, tx, SALES)).toBe(true);
      expect(await isAmountLocked(a, { invoiceId: own }, tx, SALES)).toBe(
        false,
      );
      expect(await isAmountLocked(a, { invoiceId: foreign }, tx, SALES)).toBe(
        false,
      );
      expect(await isAmountLocked(a, { invoiceId: ext }, tx, [])).toBe(false);
    });
  });

  it("amount lock and labels: a purchase follows its linked source row; a credit shows negative", async () => {
    const { a, b } = await twoOrgs();
    const bill = await createDocument(db, a, "bill", {
      payable: "50.00",
      counterpartyName: "Supplier SA",
    });
    const credit = await createDocument(db, a, "supplier_credit", {
      payable: "20.00",
    });
    const foreign = await createDocument(db, b, "bill");
    const row = await saleRow(db, a, {
      documentId: bill,
      status: 2,
      linkMethod: "mark",
    });
    await inOrg(a, async (tx) => {
      expect(await isAmountLocked(a, { expenseId: bill }, tx, ALL)).toBe(true);
      expect(await isAmountLocked(a, { expenseId: bill }, tx, [])).toBe(false);
      expect(await isAmountLocked(a, { expenseId: credit }, tx, ALL)).toBe(
        false,
      );
      expect(await isAmountLocked(a, { expenseId: foreign }, tx, ALL)).toBe(
        false,
      );
      expect(await hasOpenAmountMismatch(a, bill, tx, ALL)).toBe(false);
      const targets = [bill, credit, foreign].map((id) => ({
        type: "expense" as const,
        id,
      }));
      const labels = await labelTargets(a, targets, ALL, tx);
      expect(labels.map((l) => [l.id, l.amount, l.party])).toEqual([
        [bill, "50.00", "Supplier SA"],
        [credit, "-20.00", null],
      ]);
      expect(await labelTargets(a, targets, [], tx)).toEqual([]);
    });
    await seedFlag(db, a, {
      kind: "amount_mismatch",
      documentId: bill,
      inboundDocumentId: row.id,
    });
    await inOrg(a, async (tx) => {
      expect(await hasOpenAmountMismatch(a, bill, tx, ALL)).toBe(true);
      expect(await hasOpenAmountMismatch(a, bill, tx, [])).toBe(false);
    });
    await db
      .update(inboundDocuments)
      .set({ linkMethod: "entered" })
      .where(eq(inboundDocuments.id, row.id));
    await inOrg(a, async (tx) => {
      expect(await isAmountLocked(a, { expenseId: bill }, tx, ALL)).toBe(false);
    });
  });
});

describe("sales on document: the code itself scopes by organisation", () => {
  // Run as the owner role, so row-level security cannot hide a missing filter.
  it("never reads, links or locks another organisation's documents", async () => {
    const { a, b } = await twoOrgs();
    const foreign = await seedSaleDocument(db, b, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const foreignBill = await createDocument(db, b, "bill");
    await submit(b, { documentId: foreign });
    await saleRow(db, b, { documentId: foreignBill, status: 2 });
    const row = await saleRow(db, a);
    expect(
      await loadSaleCandidates(
        db as unknown as Db,
        a,
        identityOfRow(row),
        "GR",
        SALES,
      ),
    ).toEqual([]);
    expect(
      await findSubmittedInvoice(db as unknown as Db, a, MARK, SALES),
    ).toBeNull();
    expect(
      await linkDocumentToInvoice(
        db as unknown as Db,
        a,
        row.id,
        foreign,
        "mark",
        undefined,
        SALES,
      ),
    ).toBe("lost");
    expect(await isAmountLocked(a, { invoiceId: foreign }, db, SALES)).toBe(
      false,
    );
    expect(await isAmountLocked(a, { expenseId: foreignBill }, db, ALL)).toBe(
      false,
    );
    expect(
      await labelTargets(a, [{ type: "expense", id: foreignBill }], ALL, db),
    ).toEqual([]);
    const [after] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after).toMatchObject({ documentId: null, status: 1 });
    // Flag slots: another organisation's flag gives none, and a closed gate gives none.
    const foreignFlag = await seedFlag(db, b, { documentId: foreign });
    const own = await seedSaleDocument(db, a, { number: "A 0041" });
    const ownFlag = await seedFlag(db, a, {
      documentId: own,
      relatedDocumentId: await createDocument(db, a, "bill"),
    });
    const slots = (ids: string[], kinds: Kind[]) =>
      flagDocumentSlots(db as unknown as Db, a, ids, kinds);
    expect((await slots([foreignFlag.id], SALES)).size).toBe(0);
    expect((await slots([ownFlag.id], [])).size).toBe(0);
    expect((await slots([ownFlag.id], SALES)).get(ownFlag.id)).toMatchObject({
      invoiceId: own,
    });
  });
});

describe("cards over document", () => {
  it("shows a sale's gross total, before withholding, and a credit note positive", async () => {
    const { a } = await twoOrgs();
    const inv = await seedSaleDocument(db, a, {
      withholdingTotal: "20.00",
      payableTotal: "104.00",
    });
    const cn = await seedSaleDocument(db, a, {
      kind: "credit_note",
      number: "A 0041",
    });
    const rowA = await saleRow(db, a);
    const rowB = await saleRow(db, a, { documentNumber: "A 0041" });
    await seedFlag(db, a, { documentId: inv, inboundDocumentId: rowA.id });
    await seedFlag(db, a, { documentId: cn, inboundDocumentId: rowB.id });
    const cards = await inOrg(a, async (tx) =>
      describeExceptions(
        a,
        await listExceptions(a, { documentKinds: SALES }, tx),
        undefined,
        SALES,
      ),
    );
    const by = (id: string) =>
      cards.find((c) => c.invoiceId === id || c.creditNoteId === id)?.amount;
    expect(by(inv)).toBe("124.00");
    expect(by(cn)).toBe("124.00");
  });

  it("a flag on a document gives the same card as a flag on an old invoice", async () => {
    const { a, b } = await twoOrgs();
    const inv = await seedInvoice(db, a);
    const doc = await seedSaleDocument(db, a);
    const rowOld = await saleRow(db, a);
    const rowNew = await saleRow(db, a, { documentNumber: "A 0041" });
    await seedFlag(db, a, { invoiceId: inv.id, inboundDocumentId: rowOld.id });
    await seedFlag(db, a, { documentId: doc, inboundDocumentId: rowNew.id });
    // Another organisation's flag on its own document is not shown to org a.
    const foreign = await seedSaleDocument(db, b);
    const rowB = await saleRow(db, b);
    await seedFlag(db, b, { documentId: foreign, inboundDocumentId: rowB.id });
    const cards = await inOrg(a, async (tx) => {
      const rows = await listExceptions(a, { documentKinds: SALES }, tx);
      return describeExceptions(a, rows, undefined, SALES);
    });
    const flags = cards.filter((c) => c.kind === "open_flag");
    expect(flags).toHaveLength(2);
    const [x, y] = flags.sort((p, q) =>
      p.invoiceId === inv.id ? -1 : q.invoiceId === inv.id ? 1 : 0,
    );
    const shape = (c: typeof x) => [
      c.number,
      c.counterparty,
      c.amount,
      c.currency,
      c.target.invoiceId !== null,
    ];
    expect(shape(y)).toEqual(shape(x));
    expect(shape(x)).toEqual([
      "A 0040",
      "Fictional Client",
      "124.00",
      "EUR",
      true,
    ]);
    expect(y.invoiceId).toBe(doc);
    // Closed: the document flag has no invoice to describe.
    const closed = await inOrg(a, async (tx) =>
      describeExceptions(
        a,
        await listExceptions(a, { documentKinds: [] }, tx),
        undefined,
        [],
      ),
    );
    expect(closed.find((c) => c.invoiceId === doc)).toBeUndefined();
    expect(
      await db.select().from(documentFlags).where(eq(documentFlags.orgId, b)),
    ).toHaveLength(1);
  });

  it("mark as done on a sale's card closes the flag and leaves the record matched", async () => {
    const { a } = await twoOrgs();
    const doc = await seedSaleDocument(db, a, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const row = await saleRow(db, a);
    await db
      .update(inboundDocuments)
      .set({ documentId: doc, status: 2 })
      .where(eq(inboundDocuments.id, row.id));
    const flag = await seedFlag(db, a, {
      kind: "number_conflict",
      documentId: doc,
      inboundDocumentId: row.id,
      detailJson: { reason: "values_differ" },
    });
    const result = await inOrg(a, () => resolveFlag(a, flag.id, "dismiss"));
    expect(result).toEqual({ kind: "dismissed" });
    const [closed] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(closed.status).toBe("dismissed");
    const [after] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after).toMatchObject({ documentId: doc, status: 2 });
  });
});

describe("a synced sale is not the person's to remove", () => {
  it("a person cannot delete or cancel a synced sale", async () => {
    const { a } = await twoOrgs();
    const doc = await seedSaleDocument(db, a, {
      issuer: "external",
      origin: "integration",
      integration: "mydata",
    });
    const row = await saleRow(db, a);
    await db
      .update(inboundDocuments)
      .set({ documentId: doc, status: 2 })
      .where(eq(inboundDocuments.id, row.id));
    const deleted = await runCap("delete_invoice", { id: doc }, a);
    const voided = await runCap("void_invoice", { id: doc }, a);
    expect(deleted.ok, JSON.stringify(deleted)).toBe(false);
    expect(voided.ok, JSON.stringify(voided)).toBe(false);
    const del = errorOf(deleted);
    const voidErr = errorOf(voided);
    // The books delete rule allows delete only from draft, and an external
    // sale keeps only record_payment and void.
    expect(del.code).toBe("invalid_state");
    expect(del.message).toContain("Cannot delete");
    // refuseExternalVoid in the documents factory: a sale issued elsewhere is
    // the other tool's to void.
    expect(voidErr.code).toBe("invalid_state");
    expect(voidErr.issues).toContainEqual({
      path: "reason",
      message: "external_document",
    });
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, doc));
    expect(after).toMatchObject({ status: "issued", deletedAt: null });
    const [record] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(record).toMatchObject({ documentId: doc, status: 2 });
  });
});

describe("settleSale on a document", () => {
  it("a sale that was sent from the app is linked to its document, not built again", async () => {
    const { a, b } = await twoOrgs();
    const doc = await seedSaleDocument(db, a);
    await seedSaleDocument(db, b);
    const row = await saleRow(db, a);
    const build = vi.fn(async () => ({ invoiceId: "built" }));
    const outcome = await inOrg(a, async () => {
      // The links in settleSale read the gate through its default; open it for this run.
      const read = await import("@/lib/documents/read-kinds");
      const kinds = read.DOCUMENT_READ_KINDS as Kind[];
      kinds.push("invoice", "credit_note");
      try {
        return await settleSale(a, row, { buildInvoice: build });
      } finally {
        kinds.length = 0;
      }
    });
    expect(outcome).toEqual({
      kind: "linked",
      inboundDocumentId: row.id,
      invoiceId: doc,
    });
    expect(build).not.toHaveBeenCalled();
    const [after] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, row.id));
    expect(after).toMatchObject({
      documentId: doc,
      matchedInvoiceId: null,
      status: 2,
    });
  });

  it("a sale with another amount raises a card that names the document", async () => {
    const { a } = await twoOrgs();
    const doc = await seedSaleDocument(db, a);
    const row = await saleRow(db, a, { amount: "130.00" });
    const kinds = (await import("@/lib/documents/read-kinds"))
      .DOCUMENT_READ_KINDS as Kind[];
    kinds.push("invoice", "credit_note");
    try {
      const outcome = await inOrg(a, () => settleSale(a, row, {}));
      expect(outcome.kind).toBe("flagged");
    } finally {
      kinds.length = 0;
    }
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, a));
    expect(flag).toMatchObject({
      documentId: doc,
      invoiceId: null,
      inboundDocumentId: row.id,
    });
  });
});

describe("N-5: siblings of a record booked to a sale document", () => {
  const settleOpen = async (
    a: string,
    row: Awaited<ReturnType<typeof saleRow>>,
    build: () => Promise<{ invoiceId: string }>,
  ) => {
    const kinds = (await import("@/lib/documents/read-kinds"))
      .DOCUMENT_READ_KINDS as Kind[];
    kinds.push("invoice", "credit_note");
    try {
      return await inOrg(a, () => settleSale(a, row, { buildInvoice: build }));
    } finally {
      kinds.length = 0;
    }
  };
  const bookTo = (rowId: string, documentId: string) =>
    db
      .update(inboundDocuments)
      .set({ documentId, status: 2 })
      .where(eq(inboundDocuments.id, rowId));

  it("a second MARK of one UID with another number and amount raises a card, never a second invoice", async () => {
    const { a, b } = await twoOrgs();
    const doc = await seedSaleDocument(db, a);
    const first = await saleRow(db, a, { sourceUid: "UID-SIB-1" });
    await bookTo(first.id, doc);
    const second = await saleRow(db, a, {
      sourceUid: "UID-SIB-1",
      documentNumber: "A 0099",
      documentNumberNormalized: "A99",
      amount: "200.00",
    });
    const build = vi.fn(async () => ({ invoiceId: "built" }));
    const outcome = await settleOpen(a, second, build);
    expect(outcome.kind).toBe("flagged");
    expect(build).not.toHaveBeenCalled();
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, a));
    expect(flag).toMatchObject({ documentId: doc, invoiceId: null });
    expect(
      await db.select().from(documentFlags).where(eq(documentFlags.orgId, b)),
    ).toHaveLength(0);
  });

  it("a sibling of a void document is a cancellation, not a new invoice", async () => {
    const { a } = await twoOrgs();
    const doc = await seedSaleDocument(db, a, { status: "void" });
    const first = await saleRow(db, a, { sourceUid: "UID-SIB-2" });
    await bookTo(first.id, doc);
    const second = await saleRow(db, a, { sourceUid: "UID-SIB-2" });
    const build = vi.fn(async () => ({ invoiceId: "built" }));
    const outcome = await settleOpen(a, second, build);
    expect(outcome.kind).toBe("flagged");
    expect(build).not.toHaveBeenCalled();
  });

  it("a record booked to another organisation's document is nobody's sibling", async () => {
    const { a, b } = await twoOrgs();
    const foreign = await seedSaleDocument(db, b);
    const first = await saleRow(db, b, { sourceUid: "UID-SIB-3" });
    await bookTo(first.id, foreign);
    const row = await saleRow(db, a, { sourceUid: "UID-SIB-3" });
    const build = vi.fn(async () => ({ invoiceId: "built" }));
    await settleOpen(a, row, build);
    expect(build).toHaveBeenCalledTimes(1);
  });
});

describe("N-2: the client's tax ID carries its country", () => {
  const open = async <T>(fn: () => Promise<T>) => {
    const kinds = (await import("@/lib/documents/read-kinds"))
      .DOCUMENT_READ_KINDS as Kind[];
    kinds.push("invoice", "credit_note");
    try {
      return await fn();
    } finally {
      kinds.length = 0;
    }
  };

  it("a German 987654321 never links to a Greek 987654321, DE987654321 does", async () => {
    const { a, b } = await twoOrgs();
    const doc = await seedSaleDocument(db, a, { counterpartyCountry: "DE" });
    // The same number and client text in another organisation must stay out.
    await seedSaleDocument(db, b);
    const bare = await saleRow(db, a);
    const build = vi.fn(async () => ({ invoiceId: "built" }));
    const first = await open(() =>
      inOrg(a, () => settleSale(a, bare, { buildInvoice: build })),
    );
    expect(first.kind).not.toBe("linked");
    const [untouched] = await db
      .select()
      .from(inboundDocuments)
      .where(eq(inboundDocuments.id, bare.id));
    expect(untouched.documentId).toBeNull();
    const prefixed = await saleRow(db, a, {
      counterpartyTaxId: "DE987654321",
      documentNumber: "A 0040",
    });
    const second = await open(() =>
      inOrg(a, () => settleSale(a, prefixed, { buildInvoice: build })),
    );
    expect(second).toMatchObject({ kind: "linked", invoiceId: doc });
  });

  it("the SQL candidate search reads the country too", async () => {
    const { a } = await twoOrgs();
    const old = { issueDate: "2026-03-01", number: "ZZ 77" };
    const german = await seedSaleDocument(db, a, {
      ...old,
      counterpartyCountry: "DE",
    });
    const greek = await seedSaleDocument(db, a, { ...old, number: "ZZ 78" });
    const row = (taxId: string) =>
      saleRow(db, a, {
        counterpartyTaxId: taxId,
        documentNumber: "QQ 5",
        documentNumberNormalized: "QQ5",
        bareNumber: "0005",
        issueDate: "2026-03-04",
      });
    const ids = async (taxId: string) => {
      const identity = identityOfRow(await row(taxId));
      const found = await inOrg(a, (tx) =>
        loadSaleCandidates(tx, a, identity, "GR", SALES),
      );
      return found.flatMap((c) =>
        c.target.type === "pending" ? [] : [c.target.id],
      );
    };
    expect(await ids("987654321")).toEqual([greek]);
    expect(await ids("DE987654321")).toEqual([german]);
  });
});

describe("N-8: a card shows a bill's gross, signed", () => {
  it("the labels and the descriptions use the one signed total", async () => {
    const { a, b } = await twoOrgs();
    const gross = {
      payable: "104.00",
      lineNetTotal: "124.00",
      taxExclusiveTotal: "124.00",
      taxInclusiveTotal: "124.00",
      withholdingTotal: "20.00",
    };
    const bill = await createDocument(db, a, "bill", gross);
    const credit = await createDocument(db, a, "supplier_credit", gross);
    await createDocument(db, b, "bill", gross);
    const labels = await inOrg(a, (tx) =>
      labelTargets(
        a,
        [
          { type: "expense", id: bill },
          { type: "expense", id: credit },
        ],
        ALL,
        tx,
      ),
    );
    const amount = (id: string) => labels.find((l) => l.id === id)?.amount;
    expect(amount(bill)).toBe("124.00");
    expect(amount(credit)).toBe("-124.00");
  });
});
