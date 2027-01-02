import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PgSelectBase } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, documentLinks } from "@opentab/db/schema";
import { searchDocuments, searchQuery, type SearchInput } from "@/lib/books";
import { asApp, createDocument, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let a: string;
let b: string;
let zebra: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  a = await createOrg(db);
  b = await createOrg(db);
  [{ id: zebra }] = await db
    .insert(contacts)
    .values({ orgId: a, displayName: "Zebra Bank" })
    .returning();
  // Newest first: i4 and i3 share a date (the id decides), then i2, then i1.
  const mk = (k: "invoice" | "bill" | "credit_note", over: object) =>
    createDocument(db, a, k, over);
  ids.i1 = await mk("invoice", { issueDate: "2026-01-10", number: "A-1" });
  ids.i2 = await mk("invoice", {
    issueDate: "2026-02-10",
    number: "A-2",
    contactId: zebra,
    payable: "124.00",
    paidTotal: "24.00",
  });
  ids.i3 = await mk("invoice", { issueDate: "2026-03-10", number: "A-3" });
  ids.i4 = await mk("invoice", { issueDate: "2026-03-10", number: "A-4" });
  ids.draft = await mk("invoice", {
    issueDate: "2026-03-11",
    number: null,
    status: "draft",
  });
  ids.gone = await mk("invoice", {
    issueDate: "2026-03-12",
    number: "A-9",
    status: "draft",
    deletedAt: new Date(),
  });
  ids.bill = await mk("bill", {
    issueDate: "2026-03-10",
    number: "A-1",
    counterpartyName: "Zeta Supplies",
  });
  // Same side (sale) as the invoices, another kind.
  ids.note = await mk("credit_note", {
    issueDate: "2026-03-13",
    number: "A-7",
  });
  ids.theirs = await createDocument(db, b, "invoice", {
    issueDate: "2026-03-10",
    number: "A-1",
  });
});
afterAll(() => teardown());

const find = (input: Partial<SearchInput>, org = a) =>
  asApp(db, org, (tx) =>
    searchDocuments(tx, { orgId: org, kinds: ["invoice"], ...input }),
  );
const idsOf = async (input: Partial<SearchInput>, org = a) =>
  (await find(input, org)).rows.map((r) => r.doc.id);

describe("searchDocuments", () => {
  it("lists one kind, newest first, without deleted ones and without another organisation's", async () => {
    const page = await find({});
    const [low, high] = [ids.i3, ids.i4].sort();
    expect(page.rows.map((r) => r.doc.id)).toEqual([
      ids.draft,
      high,
      low,
      ids.i2,
      ids.i1,
    ]);
    expect(page.total).toBe(5);
    // The always-run side of isolation: B sees only its own row.
    expect(await idsOf({}, b)).toEqual([ids.theirs]);
    expect((await find({}, b)).total).toBe(1);
    // The query filters the organisation itself, not only the row-level policy: ask as the table owner.
    const asOwner = await searchDocuments(db as never, {
      orgId: b,
      kinds: ["invoice"],
    });
    expect(asOwner.rows.map((r) => r.doc.id)).toEqual([ids.theirs]);
    expect(asOwner.total).toBe(1);
  });

  it("filters by status, contact, text and date range", async () => {
    expect(await idsOf({ status: "draft" })).toEqual([ids.draft]);
    expect(await idsOf({ contactId: zebra })).toEqual([ids.i2]);
    expect(await idsOf({ query: "ZEBRA" })).toEqual([ids.i2]);
    expect(await idsOf({ query: "a-1" })).toEqual([ids.i1]);
    // The kind: the bill's name is not an invoice's, and % is no wildcard.
    expect(await idsOf({ query: "zeta" })).toEqual([]);
    expect(await idsOf({ query: "%" })).toEqual([]);
    expect(await idsOf({ kinds: ["bill"], query: "zeta" })).toEqual([ids.bill]);
    // Both ends are included.
    expect(await idsOf({ from: "2026-02-10", to: "2026-03-10" })).toEqual(
      [ids.i3, ids.i4].sort().reverse().concat(ids.i2),
    );
  });

  it("refuses an unknown status naming the kind's own, a broken cursor and a turned range", async () => {
    await expect(find({ status: "booked" })).rejects.toMatchObject({
      code: "unknown_status",
      allowed: ["draft", "issued", "void"],
    });
    await expect(find({ cursor: "nonsense" })).rejects.toMatchObject({
      code: "bad_cursor",
    });
    await expect(
      find({ from: "2026-03-01", to: "2026-02-01" }),
    ).rejects.toMatchObject({ code: "date_range" });
  });

  it("pages with a cursor: every row once, the total of the whole filter on each page", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await find({ limit: 2, cursor });
      expect(page.total).toBe(5);
      expect(page.rows.length).toBeLessThanOrEqual(2);
      seen.push(...page.rows.map((r) => r.doc.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(await idsOf({}));
    expect(new Set(seen).size).toBe(5);
  });

  it("gives each row its open balance and payment state, null where they do not apply", async () => {
    const rows = (await find({})).rows;
    const by = (id: string) => rows.find((r) => r.doc.id === id)!.balance;
    // 124.00 payable, 24.00 paid: 100.00 open.
    expect(by(ids.i2)).toEqual({
      openBalance: "100.00",
      paymentState: "partly_paid",
    });
    expect(by(ids.i1)).toEqual({
      openBalance: "100.00",
      paymentState: "unpaid",
    });
    expect(by(ids.draft)).toBeNull();
    // A credit that is issued takes 40.00 off i1; a draft credit takes nothing.
    const credit = await createDocument(db, a, "credit_note", {
      payable: "40.00",
    });
    const draftCredit = await createDocument(db, a, "credit_note", {
      payable: "10.00",
      status: "draft",
    });
    for (const [from, amount] of [
      [credit, "40.00"],
      [draftCredit, "10.00"],
    ]) {
      await db.insert(documentLinks).values({
        orgId: a,
        type: "credits",
        fromDocumentId: from,
        toDocumentId: ids.i1,
        amount,
      });
    }
    const after = (await find({})).rows.find((r) => r.doc.id === ids.i1)!;
    expect(after.balance?.openBalance).toBe("60.00");
  });

  it("answers a page of 20 in two statements: the page, and the count of the whole filter", async () => {
    // Each awaited select builder prepares one statement; a subquery is never prepared. The total is counted on its own so an empty page still has it.
    const prepared = vi.spyOn(
      PgSelectBase.prototype as unknown as { _prepare: () => unknown },
      "_prepare",
    );
    try {
      await find({});
      expect(prepared).toHaveBeenCalledTimes(2);
    } finally {
      prepared.mockRestore();
    }
  });
});

/** A page of a folded text search over 20,000 documents, with no statistics yet. */
const SEARCH_BOUND_MS = 2000;

describe("the search plan", () => {
  it("uses indexes with 20,000 documents and no table statistics, organisation in every join", async () => {
    const org = await createOrg(db);
    const other = await createOrg(db);
    const contactOf = new Map<string, string>();
    for (const o of [org, other]) {
      const [c] = await db
        .insert(contacts)
        .values({ orgId: o, displayName: "Bulk" })
        .returning();
      contactOf.set(o, c.id);
    }
    for (const [o, n, kind] of [
      [org, 10000, "invoice"],
      [org, 10000, "bill"],
      [other, 300, "invoice"],
    ] as const) {
      const bill = kind === "bill";
      await db.execute(sql`
        insert into document (org_id, kind, direction, type_code, origin, issuer, status, number, contact_id,
          issue_date, currency_code, exchange_rate, amounts_mode, payable_total, tax_inclusive_total, tax_exclusive_total, line_net_total, number_key)
        select ${o}::uuid, ${kind}, ${bill ? "purchase" : "sale"}, '380', 'manual', ${bill ? "external" : "opentab"},
          ${bill ? "booked" : "issued"}, ${bill ? null : sql`'N-' || ${o}::text || '-' || g`},
          ${contactOf.get(o)}::uuid, date '2025-01-01' + (g % 500), 'EUR', 1, 'computed', 10, 10, 10, 10, ${bill ? null : sql`'N-' || ${o}::text || '-' || g`}
        from generate_series(1, ${n}) g`);
    }
    // Issued credits that belong to this organisation's invoices exist, so the link table is not empty.
    const targets = (await db.execute(
      sql`select id from document where org_id = ${org}::uuid and kind = 'invoice' limit 5`,
    )) as unknown as { rows: { id: string }[] };
    expect(targets.rows).toHaveLength(5);
    for (const target of targets.rows) {
      const credit = await createDocument(db, org, "credit_note", {
        payable: "5.00",
      });
      await db.insert(documentLinks).values({
        orgId: org,
        type: "credits",
        fromDocumentId: credit,
        toDocumentId: target.id,
        amount: "5.00",
      });
    }
    const linked = (await db.execute(
      sql`select count(*)::int as n from document_link where org_id = ${org}::uuid`,
    )) as unknown as { rows: { n: number }[] };
    expect(linked.rows[0].n).toBe(5);
    const q = asApp(db, org, async (tx) => {
      const { sql: text, params } = searchQuery(tx, {
        orgId: org,
        kinds: ["invoice"],
        query: "N-",
      }).toSQL();
      // Test values only: the statement is explained with its parameters written in.
      const inline = text.replace(
        /\$(\d+)/g,
        (_, n) => `'${params[Number(n) - 1]}'`,
      );
      const res = (await tx.execute(
        sql.raw(`explain (format json) ${inline}`),
      )) as unknown as { rows: Record<string, unknown>[] };
      return JSON.stringify(
        (res.rows[0] as Record<string, unknown>)["QUERY PLAN"],
      );
    });
    type Node = {
      "Node Type": string;
      "Relation Name"?: string;
      "Index Name"?: string;
      Plans?: Node[];
    };
    const nodes = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(nodes)];
    const all = nodes(JSON.parse(await q)[0].Plan);
    const read = (t: string) =>
      all.filter((n) => n["Node Type"] === t).map((n) => n["Relation Name"]);
    expect(read("Seq Scan")).toEqual([]);
    // The organisation is in every join: the contact and the credit's document are read by their (org, id) key.
    const keys = all.map((n) => n["Index Name"]);
    expect(keys).toContain("contact_org_id_id_idx");
    expect(keys).toContain("document_org_id_id_idx");
    expect(read("Index Scan")).toEqual(expect.arrayContaining(["document"]));
    // Run, not only planned: a folded text search answers within the bound with the real total.
    const started = performance.now();
    const page = await asApp(db, org, (tx) =>
      searchDocuments(tx, { orgId: org, kinds: ["invoice"], query: "n-" }),
    );
    const took = performance.now() - started;
    expect([page.rows.length, page.total]).toEqual([20, 10000]);
    expect(took, `${took} ms`).toBeLessThan(SEARCH_BOUND_MS);
  });
});
