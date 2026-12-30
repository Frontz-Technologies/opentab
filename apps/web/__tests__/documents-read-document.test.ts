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
import {
  asApp,
  createDocument,
  createDraftInvoice,
  createOrg,
} from "./books/writer-fixtures";
import { bizArb, seedBiz, type Biz } from "./helpers/document-read-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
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
import type { DocumentFilters } from "@/lib/documents/list-filters";
import { convertQuoteToSale } from "@/lib/invoicing/convert-quote";
import { createDraftInvoice as createDraftInvoiceLib } from "@/lib/invoicing/draft-invoices";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let orgEmpty: string;
let biz: Biz[];

const withIndex = (bs: Biz[]) => bs.map((b, i) => ({ ...b, number: `N-${i}` }));

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  org = await createOrg(db);
  orgEmpty = await createOrg(db);
  biz = withIndex(fc.sample(bizArb, { numRuns: 160, seed: 817 }));
  await seedBiz(db, org, biz);
});
afterAll(async () => {
  await teardown();
});

const list = (orgId: string, filters: DocumentFilters = {}) =>
  asApp(db, orgId, (tx) =>
    listDocuments(orgId, { limit: 200, ...filters }, tx),
  );
const count = (orgId: string, filters: DocumentFilters = {}) =>
  asApp(db, orgId, (tx) => countDocuments(orgId, filters, tx));

describe("the document branch of the list", () => {
  it("lists each row once, newest first, page by page", async () => {
    const whole = await list(org);
    const sorted = [...whole].sort(
      (x, y) =>
        (y.date ?? "").localeCompare(x.date ?? "") ||
        (x.type < y.type ? -1 : x.type > y.type ? 1 : 0) ||
        (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
    expect(whole.map((r) => r.id)).toEqual(sorted.map((r) => r.id));
    expect(new Set(whole.map((r) => r.id)).size).toBe(whole.length);
    expect(await count(org)).toBe(whole.length);
    for (const size of [1, 7]) {
      const paged = [];
      for (let offset = 0; offset < whole.length; offset += size) {
        paged.push(
          ...(await asApp(db, org, (tx) =>
            listDocuments(org, { limit: size, offset }, tx),
          )),
        );
      }
      expect(paged).toEqual(whole);
    }
    // Not a credit note, a void bill, a deleted draft: never listed.
    const listed = new Set(whole.map((r) => r.id));
    for (const b of biz) {
      if (b.type === "credit_note") expect(listed.has(b.id)).toBe(false);
      if (b.state === "deleted") expect(listed.has(b.id)).toBe(false);
      if (b.type.startsWith("bill") && b.state === "void")
        expect(listed.has(b.id)).toBe(false);
    }
    expect(listed.size).toBeGreaterThan(5);
    // Linked sources and manual files reach foundIn and the badges.
    const badges = new Set(whole.flatMap((r) => r.badges));
    const sources = new Set(whole.flatMap((r) => r.foundIn));
    expect([...badges].sort()).toEqual([
      "email",
      "mydata",
      "opentab",
      "upload",
    ]);
    expect(sources.has("mailbox")).toBe(true);
    expect(sources.has("mydata_received")).toBe(true);
  });

  it("filters by direction and period", async () => {
    const byId = new Map(biz.map((x) => [x.id, x]));
    for (const filters of [
      { direction: "issued" as const },
      { direction: "received" as const },
      { period: { from: "2026-03-05", to: "2026-03-12" } },
      { direction: "received" as const, period: { from: "2026-03-12" } },
    ]) {
      const rows = await list(org, filters);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        const x = byId.get(r.id)!;
        if ("direction" in filters)
          expect(x.type === "invoice").toBe(filters.direction === "issued");
        if ("period" in filters) {
          const { from, to } = filters.period as { from: string; to?: string };
          expect(x.date >= from && (!to || x.date <= to)).toBe(true);
        }
      }
      expect(await count(org, filters)).toBe(rows.length);
    }
  });

  it("reads only its own organisation, with no row level security to lean on", async () => {
    const direct = db as unknown as Db;
    expect(await listDocuments(orgEmpty, { limit: 200 }, direct)).toEqual([]);
    expect(await listExceptions(orgEmpty, {}, direct)).toEqual([]);
    expect(await countExpenseIssues(orgEmpty, direct)).toEqual({
      receipt: 0,
      category: 0,
      vat: 0,
      any: 0,
    });
  });

  it("never shows another organisation's document rows", async () => {
    expect(await list(orgEmpty)).toEqual([]);
    expect(await count(orgEmpty)).toBe(0);
  });
});

describe("search over document", () => {
  const searchAll = async (query: string) => {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const r = await asApp(db, org, (tx) =>
        searchDocuments(org, { query, limit: 3, cursor }, tx),
      );
      if (!r.ok) throw new Error("cursor");
      out.push(...r.documents.map((d) => d.id));
      cursor = r.nextCursor ?? undefined;
    } while (cursor);
    return out;
  };

  it("matches folded names whatever their case and accents", async () => {
    const lower = await searchAll("ελληνικα");
    expect(lower.length).toBeGreaterThan(0);
    expect(await searchAll("ΕΛΛΗΝΙΚΆ")).toEqual(lower);
    expect(new Set(lower).size).toBe(lower.length);
    expect(await searchAll("zzz-none")).toEqual([]);
  });
});

describe("a draft shows and searches by its contact's name", () => {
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
    asApp(db, orgId, (tx) => listDocuments(orgId, { limit: 200 }, tx));

  it("lists a draft under the contact's display name", async () => {
    const id = await createDraftInvoice(db, org, { contactId: mueller });
    const rows = await listed(org);
    expect(rows.find((r) => r.id === id)?.counterparty).toBe("Müller & Söhne");
  });

  it("searches a draft by the contact's name, folded", async () => {
    const id = await createDraftInvoice(db, org, { contactId: mueller });
    const r = await asApp(db, org, (tx) =>
      searchDocuments(org, { query: "müller" }, tx),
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
    const made = await createDraftInvoiceLib(org, {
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
    });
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
      searchDocuments(org, { query: "renamed" }, tx),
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
      searchDocuments(org, { query: "müller" }, tx),
    );
    expect(r.ok && !r.documents.some((d) => d.id === otherDraft)).toBe(true);
    const otherRows = await listed(other);
    expect(otherRows.find((row) => row.id === otherDraft)?.counterparty).toBe(
      "Müller & Söhne",
    );
  });
});

describe("exceptions and issues over document", () => {
  it("only reads kinds and states that count, never a credit note, a deleted row or a void purchase", async () => {
    const rows = await asApp(db, org, (tx) => listExceptions(org, {}, tx));
    const byId = new Map(biz.map((x) => [x.id, x]));
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) {
      const x = byId.get((r.expenseId ?? r.invoiceId) as string)!;
      expect(x.type).not.toBe("credit_note");
      if (x.type !== "invoice") expect(x.state).not.toBe("void");
      expect(x.state).not.toBe("deleted");
    }
  });

  it("counts each purchase issue, never all purchases", async () => {
    const issues = await asApp(db, org, (tx) => countExpenseIssues(org, tx));
    // Each fix is needed by some rows and not by others, so a broken rule shows.
    const purchases = biz.filter(
      (x) => x.type.endsWith("bill") || x.type === "supplier_credit",
    ).length;
    for (const k of ["receipt", "category", "vat"] as const) {
      expect(issues[k]).toBeGreaterThan(0);
      expect(issues[k]).toBeLessThan(purchases);
    }
  });

  it("gives a scorecard with the months of the documents", async () => {
    const card = await asApp(db, org, (tx) =>
      getScorecard(org, "2026-03-30", tx),
    );
    expect(card.months.some((m) => m.total > 0)).toBe(true);
  });
});

describe("the query plan", () => {
  it("stays on an index with 20,000 documents", async () => {
    const big = await createOrg(db);
    await db.execute(sql`
      insert into document (org_id, kind, direction, type_code, origin, issuer, status,
        number, issue_date, currency_code, exchange_rate, amounts_mode, counterparty_name,
        line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total)
      select ${big}::uuid, 'bill', 'purchase', '380', 'manual', 'external', 'booked',
        'B-' || g, date '2025-01-01' + (g % 700), 'EUR', 1, 'computed', 'Supplier ' || (g % 50),
        10, 10, 10, 10
      from generate_series(1, 20000) g`);
    await db.execute(sql`analyze document`);
    const q = documentKeys(big, branchFilters(big, {}), db as unknown as Db)
      .orderBy(sql`sort_date desc nulls last`, sql`"type"`, sql`"id"`)
      .limit(50);
    const plan = await db.execute(sql`explain ${q}`);
    const text = JSON.stringify(plan);
    expect(text).toMatch(/document_org_/);
    expect(text).not.toMatch(/Seq Scan on document[^_]/);

    const [{ n }] = (await db
      .select({ n: sql<number>`count(*)::int` })
      .from(documents)) as { n: number }[];
    expect(n).toBeGreaterThanOrEqual(20000);
  }, 120000);

  it("scopes every subquery of the VAT rule by organisation", () => {
    const q = (db as unknown as Db)
      .select({ id: documents.id })
      .from(documents)
      .where(documentIssueConditions(org).vat)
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
    const big = await createOrg(db);
    await db.execute(sql`
      insert into document (org_id, kind, direction, type_code, origin, issuer, status,
        number, issue_date, currency_code, exchange_rate, amounts_mode, counterparty_name,
        line_net_total, tax_exclusive_total, tax_inclusive_total, payable_total)
      select ${big}::uuid, 'bill', 'purchase', '380', 'manual', 'external', 'booked',
        'B-' || g, date '2025-01-01' + (g % 700), 'EUR', 1, 'computed', 'S',
        10, 10, 10, 10
      from generate_series(1, 20000) g`);
    await db.execute(sql`
      insert into document_line (org_id, document_id, position, name, quantity, unit_price, net_amount)
      select org_id, id, 1, 'L', 1, 10, 10 from document where org_id = ${big}::uuid`);
    await db.execute(sql`
      insert into document_line_tax (org_id, document_id, line_id, tax_type, category_code, rate, base_amount, amount)
      select org_id, document_id, id, 'vat', 'Z', 0, 10, 0 from document_line where org_id = ${big}::uuid`);
    await db.execute(sql`analyze document`);
    await db.execute(sql`analyze document_line`);
    await db.execute(sql`analyze document_line_tax`);
    const started = performance.now();
    const counts = await asApp(db, big, (tx) => countExpenseIssues(big, tx));
    const ms = performance.now() - started;
    expect(counts.vat).toBe(20000);
    expect(ms).toBeLessThan(3000);
  }, 120000);
});
