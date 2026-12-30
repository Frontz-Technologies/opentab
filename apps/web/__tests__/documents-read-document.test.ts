import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  documents,
  quoteItems,
  quotes,
  QUOTE_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books/kinds";
import {
  asApp,
  createDocument,
  createDraftInvoice,
  createOrg,
} from "./books/writer-fixtures";
import {
  bizArb,
  seedNew,
  seedOld,
  type Biz,
} from "./helpers/document-read-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/fx", async (original) => ({
  ...(await original<typeof import("@/lib/fx")>()),
  getFxRateWithFallback: vi.fn(
    async (_date: Date, from: string, to: string) => ({
      rate: from === to ? 1 : 1.1,
    }),
  ),
}));

import {
  countDocuments,
  listDocuments,
  searchDocuments,
  listExceptions,
  countExpenseIssues,
  getScorecard,
} from "@/lib/documents";
import { branchFilters, documentKeys } from "@/lib/documents/list";
import { documentIssueConditions } from "@/lib/documents/document-issues";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import { convertQuoteToSale } from "@/lib/invoicing/convert-quote";
import { createDraftInvoice as createDraftInvoiceLib } from "@/lib/invoicing/draft-invoices";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgOld: string;
let orgNew: string;
let orgEmpty: string;
let biz: Biz[];
const ALL = KINDS;

const withIndex = (bs: Biz[]) => bs.map((b, i) => ({ ...b, number: `N-${i}` }));

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgOld = await createOrg(db);
  orgNew = await createOrg(db);
  orgEmpty = await createOrg(db);
  biz = withIndex(fc.sample(bizArb, { numRuns: 160, seed: 817 }));
  await seedOld(db, orgOld, biz);
  await seedNew(db, orgNew, biz);
});
afterAll(async () => {
  await teardown();
});

async function pages<T extends { id: string }>(
  next: (offset: number) => Promise<T[]>,
  size: number,
): Promise<T[][]> {
  const out: T[][] = [];
  for (let offset = 0; ; offset += size) {
    const page = await next(offset);
    if (page.length === 0) return out;
    out.push(page);
  }
}

describe("the document branch of the list", () => {
  it("invoices and credit notes are on, purchases are off", async () => {
    expect(DOCUMENT_READ_KINDS).toEqual(["invoice", "credit_note"]);
    const rows = await asApp(db, orgNew, (tx) =>
      listDocuments(orgNew, { limit: 200, documentKinds: [] }, tx),
    );
    expect(rows).toEqual([]);
    expect(
      await asApp(db, orgNew, (tx) =>
        countDocuments(orgNew, { documentKinds: [] }, tx),
      ),
    ).toBe(0);
  });

  it("with no document rows gives the same list and count as before", async () => {
    const before = await asApp(db, orgOld, (tx) =>
      listDocuments(orgOld, { limit: 200 }, tx),
    );
    const after = await asApp(db, orgOld, (tx) =>
      listDocuments(orgOld, { limit: 200, documentKinds: ALL }, tx),
    );
    expect(before.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
    expect(
      await asApp(db, orgOld, (tx) =>
        countDocuments(orgOld, { documentKinds: ALL }, tx),
      ),
    ).toBe(await asApp(db, orgOld, (tx) => countDocuments(orgOld, {}, tx)));
  });

  it("gives the same entries from document as from the old tables, page by page", async () => {
    const run = (org: string, kinds: typeof ALL | undefined, size: number) =>
      pages(
        (offset) =>
          asApp(db, org, (tx) =>
            listDocuments(
              org,
              { limit: size, offset, documentKinds: kinds },
              tx,
            ),
          ),
        size,
      );
    for (const size of [1, 7, 200]) {
      const oldPages = await run(orgOld, undefined, size);
      const newPages = await run(orgNew, ALL, size);
      expect(newPages).toEqual(oldPages);
      // Absolute checks: the pages join into the whole list, in the stated order.
      const whole = (await run(orgNew, ALL, 200)).flat();
      expect(newPages.flat()).toEqual(whole);
      const sorted = [...whole].sort(
        (x, y) =>
          (y.date ?? "").localeCompare(x.date ?? "") ||
          (x.type < y.type ? -1 : x.type > y.type ? 1 : 0) ||
          (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
      );
      expect(whole.map((r) => r.id)).toEqual(sorted.map((r) => r.id));
      const ids = newPages.flat().map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
    // Not a credit note, a void bill, a deleted draft: never listed.
    const listed = new Set(
      (await run(orgNew, ALL, 200)).flat().map((r) => r.id),
    );
    for (const b of biz) {
      if (b.type === "credit_note") expect(listed.has(b.id)).toBe(false);
      if (b.state === "deleted") expect(listed.has(b.id)).toBe(false);
      if (b.type.startsWith("bill") && b.state === "void")
        expect(listed.has(b.id)).toBe(false);
    }
    expect(listed.size).toBeGreaterThan(5);
    // Linked sources and manual files reach foundIn and the badges.
    const rows = (await run(orgNew, ALL, 200)).flat();
    const badges = new Set(rows.flatMap((r) => r.badges));
    const sources = new Set(rows.flatMap((r) => r.foundIn));
    expect([...badges].sort()).toEqual([
      "email",
      "mydata",
      "opentab",
      "upload",
    ]);
    expect(sources.has("mailbox")).toBe(true);
    expect(sources.has("mydata_received")).toBe(true);
  });

  it("filters by direction and period like the old tables", async () => {
    for (const filters of [
      { direction: "issued" as const },
      { direction: "received" as const },
      { period: { from: "2026-03-05", to: "2026-03-12" } },
      { direction: "received" as const, period: { from: "2026-03-12" } },
    ]) {
      const a = await asApp(db, orgOld, (tx) =>
        listDocuments(orgOld, { limit: 200, ...filters }, tx),
      );
      const b = await asApp(db, orgNew, (tx) =>
        listDocuments(
          orgNew,
          { limit: 200, ...filters, documentKinds: ALL },
          tx,
        ),
      );
      expect(b).toEqual(a);
      expect(
        await asApp(db, orgNew, (tx) =>
          countDocuments(orgNew, { ...filters, documentKinds: ALL }, tx),
        ),
      ).toBe(a.length);
    }
  });

  it("reads only its own organisation, with no row level security to lean on", async () => {
    const direct = db as unknown as Db;
    expect(
      await listDocuments(orgEmpty, { limit: 200, documentKinds: ALL }, direct),
    ).toEqual([]);
    expect(
      await listExceptions(orgEmpty, { documentKinds: ALL }, direct),
    ).toEqual([]);
    expect(await countExpenseIssues(orgEmpty, direct, ALL)).toEqual({
      receipt: 0,
      category: 0,
      vat: 0,
      any: 0,
    });
    const fromOld = await listDocuments(
      orgOld,
      { limit: 200, documentKinds: ALL },
      direct,
    );
    expect(fromOld).toEqual(
      await listDocuments(orgOld, { limit: 200 }, direct),
    );
  });

  it("never shows another organisation's document rows", async () => {
    const rows = await asApp(db, orgEmpty, (tx) =>
      listDocuments(orgEmpty, { limit: 200, documentKinds: ALL }, tx),
    );
    expect(rows).toEqual([]);
    const fromOld = await asApp(db, orgOld, (tx) =>
      listDocuments(orgOld, { limit: 200, documentKinds: ALL }, tx),
    );
    const newIds = new Set(biz.map((b) => b.id));
    expect(fromOld.every((r) => newIds.has(r.id))).toBe(true);
    expect(
      await asApp(db, orgEmpty, (tx) =>
        countDocuments(orgEmpty, { documentKinds: ALL }, tx),
      ),
    ).toBe(0);
  });
});

describe("search over document", () => {
  const searchAll = async (
    org: string,
    query: string,
    kinds?: readonly (typeof ALL)[number][],
  ) => {
    const out: string[][] = [];
    let cursor: string | undefined;
    for (;;) {
      const r = await asApp(db, org, (tx) =>
        searchDocuments(
          org,
          { query, limit: 3, cursor, documentKinds: kinds },
          tx,
        ),
      );
      if (!r.ok) throw new Error("cursor");
      out.push(r.documents.map((d) => d.id));
      if (!r.nextCursor) return out;
      cursor = r.nextCursor;
    }
  };

  it("matches folded names, numbers and tax ids as the old tables do", async () => {
    const queries = [
      "ελληνικα",
      "ΕΛΛΗΝΙΚΆ",
      "αλφα ε.π.ε",
      "smith",
      "ΜΗΚΟΣ",
      "N-1",
      biz[0].taxId.slice(2, 6),
      "zzz-none",
    ];
    let matched = 0;
    for (const q of queries) {
      const a = await searchAll(orgOld, q);
      const b = await searchAll(orgNew, q, ALL);
      expect(b).toEqual(a);
      matched += a.flat().length;
    }
    expect(matched).toBeGreaterThan(5);
  });

  it("shows nothing from document while gated", async () => {
    expect(await searchAll(orgNew, "smith", [])).toEqual([[]]);
  });
});

describe("a draft shows and searches by its contact's name", () => {
  const INVOICE_KINDS = ["invoice"] as const;
  let org: string;
  let mueller: string;

  beforeAll(async () => {
    org = await createOrg(db);
    const [c] = await db
      .insert(contacts)
      .values({ orgId: org, displayName: "Müller & Söhne" })
      .returning();
    mueller = c.id;
  });

  const listed = (orgId: string) =>
    asApp(db, orgId, (tx) =>
      listDocuments(orgId, { limit: 200, documentKinds: INVOICE_KINDS }, tx),
    );

  it("lists a draft under the contact's display name", async () => {
    const id = await createDraftInvoice(db, org, { contactId: mueller });
    const rows = await listed(org);
    expect(rows.find((r) => r.id === id)?.counterparty).toBe("Müller & Söhne");
  });

  it("searches a draft by the contact's name, folded", async () => {
    const id = await createDraftInvoice(db, org, { contactId: mueller });
    const r = await asApp(db, org, (tx) =>
      searchDocuments(
        org,
        { query: "müller", documentKinds: INVOICE_KINDS },
        tx,
      ),
    );
    expect(r.ok && r.documents.some((d) => d.id === id)).toBe(true);
  });

  it("covers a draft made from an accepted quote", async () => {
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org, displayName: "Omega Trading" })
      .returning();
    const [quote] = await db
      .insert(quotes)
      .values({
        orgId: org,
        contactId: contact.id,
        quoteNumber: `Q-${Math.random()}`,
        status: QUOTE_STATUS.ACCEPTED,
        issueDate: "2026-12-01",
        currencyCode: "EUR",
        contactName: "Omega Trading",
      })
      .returning();
    await db.insert(quoteItems).values({
      quoteId: quote.id,
      sortOrder: 0,
      name: "Work",
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "24",
      taxAmount: "0",
      lineTotal: "0",
    });
    const made = await asApp(db, org, (tx) =>
      convertQuoteToSale(tx, {
        orgId: org,
        quoteId: quote.id,
        issueDate: "2026-12-15",
      }),
    );
    expect(made.ok).toBe(true);
    const id = (made as { invoiceId: string }).invoiceId;
    const rows = await listed(org);
    expect(rows.find((r) => r.id === id)?.counterparty).toBe("Omega Trading");
  });

  it("covers a draft made by createDraftInvoice", async () => {
    const made = await createDraftInvoiceLib(
      org,
      {
        contactId: mueller,
        issueDate: "2026-12-20",
        currencyCode: "EUR",
        usesInclusiveTax: false,
        notes: "",
        terms: "",
        internalNotes: "",
        dueDate: "",
        items: [
          {
            sortOrder: 0,
            name: "Work",
            description: "",
            quantity: "2",
            unitPrice: "50.00",
            unit: "",
            taxCategory: "standard",
            taxRate: "24",
          },
        ],
      },
      INVOICE_KINDS,
    );
    const rows = await listed(org);
    expect(rows.find((r) => r.id === made.invoice.id)?.counterparty).toBe(
      "Müller & Söhne",
    );
  });

  it("keeps an issued invoice's own name when the contact is renamed", async () => {
    const [contact] = await db
      .insert(contacts)
      .values({ orgId: org, displayName: "Issued As Ltd" })
      .returning();
    const id = await createDocument(db, org, "invoice", {
      contactId: contact.id,
      counterpartyName: "Issued As Ltd",
    });
    await db
      .update(contacts)
      .set({ displayName: "Renamed GmbH" })
      .where(eq(contacts.id, contact.id));
    const rows = await listed(org);
    expect(rows.find((r) => r.id === id)?.counterparty).toBe("Issued As Ltd");
    const r = await asApp(db, org, (tx) =>
      searchDocuments(
        org,
        { query: "renamed", documentKinds: INVOICE_KINDS },
        tx,
      ),
    );
    expect(r.ok && !r.documents.some((d) => d.id === id)).toBe(true);
  });

  it("never shows another organisation's contact or its drafts", async () => {
    const other = await createOrg(db);
    const [c] = await db
      .insert(contacts)
      .values({ orgId: other, displayName: "Müller & Söhne" })
      .returning();
    const otherDraft = await createDraftInvoice(db, other, { contactId: c.id });
    const rows = await listed(org);
    expect(rows.some((r) => r.id === otherDraft)).toBe(false);
    const r = await asApp(db, org, (tx) =>
      searchDocuments(
        org,
        { query: "müller", documentKinds: INVOICE_KINDS },
        tx,
      ),
    );
    expect(r.ok && !r.documents.some((d) => d.id === otherDraft)).toBe(true);
    const otherRows = await listed(other);
    expect(otherRows.find((row) => row.id === otherDraft)?.counterparty).toBe(
      "Müller & Söhne",
    );
  });
});

describe("exceptions, issues and scorecard over document", () => {
  it("list the same exceptions", async () => {
    const a = await asApp(db, orgOld, (tx) => listExceptions(orgOld, {}, tx));
    const b = await asApp(db, orgNew, (tx) =>
      listExceptions(orgNew, { documentKinds: ALL }, tx),
    );
    const key = (r: (typeof a)[number]) => [
      r.kind,
      r.date,
      r.expenseId ?? r.invoiceId,
    ];
    expect(b.map(key)).toEqual(a.map(key));
    expect(a.length).toBeGreaterThan(3);
    expect(
      (
        await asApp(db, orgNew, (tx) =>
          listExceptions(orgNew, { documentKinds: [] }, tx),
        )
      ).length,
    ).toBe(0);
  });

  it("only reads kinds and states that count, never a credit note, a deleted row or a void purchase", async () => {
    const b = await asApp(db, orgNew, (tx) =>
      listExceptions(orgNew, { documentKinds: ALL }, tx),
    );
    const byId = new Map(biz.map((x) => [x.id, x]));
    expect(b.length).toBeGreaterThan(3);
    for (const r of b) {
      const x = byId.get((r.expenseId ?? r.invoiceId) as string)!;
      expect(x.type).not.toBe("credit_note");
      if (x.type !== "invoice") expect(x.state).not.toBe("void");
      expect(x.state).not.toBe("deleted");
    }
  });

  it("counts the same issues", async () => {
    const a = await asApp(db, orgOld, (tx) => countExpenseIssues(orgOld, tx));
    const b = await asApp(db, orgNew, (tx) =>
      countExpenseIssues(orgNew, tx, ALL),
    );
    expect(b).toEqual(a);
    expect(a.any).toBeGreaterThan(0);
    // Each fix is needed by some rows and not by others, so a broken rule shows.
    const purchases = biz.filter(
      (x) => x.type.endsWith("bill") || x.type === "supplier_credit",
    ).length;
    for (const k of ["receipt", "category", "vat"] as const) {
      expect(a[k]).toBeGreaterThan(0);
      expect(a[k]).toBeLessThan(purchases);
    }
  });

  it("gives the same scorecard", async () => {
    const a = await asApp(db, orgOld, (tx) =>
      getScorecard(orgOld, "2026-03-30", tx),
    );
    const b = await asApp(db, orgNew, (tx) =>
      getScorecard(orgNew, "2026-03-30", tx, ALL),
    );
    expect(b).toEqual(a);
    expect(a.months.some((m) => m.total > 0)).toBe(true);
  });
});

describe("the query plan", () => {
  it("stays on an index with 20,000 documents, and the gate adds no table", async () => {
    const org = await createOrg(db);
    await db.execute(sql`
      insert into document (org_id, kind, direction, type_code, origin, issuer, status,
        number, issue_date, currency_code, exchange_rate, amounts_mode, counterparty_name,
        line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total)
      select ${org}::uuid, 'bill', 'purchase', '380', 'manual', 'external', 'booked',
        'B-' || g, date '2025-01-01' + (g % 700), 'EUR', 1, 'computed', 'Supplier ' || (g % 50),
        10, 10, 10, 10
      from generate_series(1, 20000) g`);
    await db.execute(sql`analyze document`);
    const q = documentKeys(
      org,
      branchFilters(org, { documentKinds: ["bill"] }),
      db as unknown as Db,
    )
      .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
      .limit(50);
    const plan = await db.execute(sql`explain ${q}`);
    const text = JSON.stringify(plan);
    expect(text).toMatch(/document_org_/);
    expect(text).not.toMatch(/Seq Scan on document[^_]/);

    const gated = documentKeys(
      org,
      branchFilters(org, { documentKinds: [] }),
      db as unknown as Db,
    ).toSQL().sql;
    expect(gated).not.toContain('"document"');
    const [{ n }] = (await db
      .select({ n: sql<number>`count(*)::int` })
      .from(documents)) as { n: number }[];
    expect(n).toBeGreaterThanOrEqual(20000);
  }, 120000);

  it("scopes every subquery of the VAT rule by organisation", () => {
    const q = (db as unknown as Db)
      .select({ id: documents.id })
      .from(documents)
      .where(documentIssueConditions(orgNew).vat)
      .toSQL().sql;
    for (const table of [
      "document_line_tax",
      "document_line",
      "document_flag",
      "inbound_document",
    ]) {
      expect(q).toContain(`"${table}"."org_id" = `);
    }
  });

  it("counts the issues of 20,000 documents with lines and taxes in about a second", async () => {
    const org = await createOrg(db);
    await db.execute(sql`
      insert into document (org_id, kind, direction, type_code, origin, issuer, status,
        number, issue_date, currency_code, exchange_rate, amounts_mode, counterparty_name,
        line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total)
      select ${org}::uuid, 'bill', 'purchase', '380', 'manual', 'external', 'booked',
        'B-' || g, date '2025-01-01' + (g % 700), 'EUR', 1, 'computed', 'S',
        10, 10, 10, 10
      from generate_series(1, 20000) g`);
    await db.execute(sql`
      insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount)
      select org_id, id, 1, 'L', 1, 10, 10 from document where org_id = ${org}::uuid`);
    await db.execute(sql`
      insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount)
      select org_id, document_id, id, 'vat', 'Z', 0, 10, 0 from document_line where org_id = ${org}::uuid`);
    await db.execute(sql`analyze document`);
    await db.execute(sql`analyze document_line`);
    await db.execute(sql`analyze document_line_tax`);
    const started = performance.now();
    const counts = await asApp(db, org, (tx) =>
      countExpenseIssues(org, tx, ["bill"]),
    );
    const ms = performance.now() - started;
    expect(counts.vat).toBe(20000);
    expect(ms).toBeLessThan(3000);
  }, 120000);
});
