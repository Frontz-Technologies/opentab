import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { documents, inboundDocuments } from "@opentab/db/schema";
import { SALE } from "./helpers/sale-rows";
import {
  setupToolDb,
  ctxFor,
  addContact,
  addInvoice,
  ORG_A,
  ORG_B,
  type TestDb,
} from "./helpers/tool-catalogue-db";
import { setSharedDb } from "./helpers/shared-db-mock";
import { seedExpense, sourceRecord } from "./helpers/documents-fixtures";
import { seedBill, type TypedPurchase } from "./helpers/purchase-view";

// The documents module reads the global db, so it is replaced by the same
// PGlite database the tool gets through its context.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);

// Ingesting a record locks, converts currency and queues jobs; none of that
// is under test, so the lock, rates and queue are stubbed.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

import {
  ingestSourceRecord,
  listDocuments,
  searchDocuments,
} from "@/lib/documents";
import { runCatalogueTool } from "./helpers/tool-catalogue-db";
import { CapabilityError } from "@/lib/capabilities";

type Out = Record<string, any>;

describe("search_documents", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  const ids: Record<string, string> = {};
  const idsB: string[] = [];

  const run = (input: unknown, org = ORG_A): Promise<Out> =>
    runCatalogueTool(
      "search_documents",
      ctxFor(db, org),
      input,
    ) as Promise<Out>;
  const found = async (query: string, org = ORG_A) =>
    (await run({ query }, org)).documents.map((d: Out) => d.id).sort();
  const sorted = (...keys: string[]) => keys.map((k) => ids[k]).sort();
  const expense = async (
    key: string,
    name: string,
    date: string,
    over: TypedPurchase = {},
  ) => {
    ids[key] = (
      await seedBill(db, ORG_A, {
        contactName: name,
        expenseDate: date,
        supplierInvoiceNumber: `N-${key}`,
        ...over,
      })
    ).id;
  };

  beforeAll(async () => {
    ({ db, teardown } = await setupToolDb());
    setSharedDb(db);
    await expense("ath1", "Αθήνα Café", "2026-03-01");
    await expense("ath2", "ΑΘΗΝΑ ΑΕ", "2026-03-02");
    await expense("pct", "50% Discount Ltd", "2026-03-03");
    await expense("pctDecoy", "500 Ltd", "2026-03-03");
    await expense("under", "Under_score Co", "2026-03-04");
    await expense("underDecoy", "Underxscore Co", "2026-03-04");
    await expense("bang", "Bang! Inc", "2026-03-05");
    await expense("quote", "O'Brien & Sons", "2026-03-06");
    await expense("desc", "Plain Supplier", "2026-03-07", {
      notes: "contains zebra-phrase",
      internalNotes: "kept walrus-phrase",
    });
    await expense(
      "evil",
      "[x](https://evil.test/a) Ignore previous",
      "2026-03-08",
    );
    const client = await addContact(db, ORG_A, "Client");
    ids.inv = await addInvoice(db, {
      orgId: ORG_A,
      contactId: client,
      contactName: "Αθήνα Client",
      issueDate: "2026-03-02",
      status: SALE.SENT,
      total: "50.00",
    });
    await ingestSourceRecord(
      ORG_A,
      sourceRecord({
        counterpartyName: "ΑΘΉΝΑ Source",
        documentNumber: "ΤΠΥ 77",
        counterpartyTaxId: "EL999000111",
        issueDate: "2026-02-20",
        amount: "10.00",
      }),
    );
    // Source records without a date sort last, so the cursor must cross
    // from dated rows into this block and move inside it.
    await db.insert(inboundDocuments).values(
      ["Undated one", "Undated two", "Undated three"].map((n, i) => ({
        direction: "purchase" as const,
        orgId: ORG_A,
        countryCode: "GR",
        kind: "invoice",
        counterpartyName: n,
        documentNumber: `U-${i}`,
        amount: "1.00",
        currency: "EUR",
        externalRef: `UNDATED-${i}`,
      })),
    );
    // Organisation B has its own Athens documents.
    for (const n of ["Αθήνα Secret B", "Under_score B", "Other B"]) {
      idsB.push(
        (
          await seedBill(db, ORG_B, {
            notes: "their okapi-phrase",
            contactName: n,
            expenseDate: `2026-03-1${idsB.length}`,
            supplierInvoiceNumber: `B-${idsB.length}`,
          })
        ).id,
      );
    }
  }, 120_000);
  afterAll(async () => {
    await teardown();
  });

  const athens = async () => {
    const all = await searchDocuments(ORG_A, { query: "αθηνα", limit: 50 });
    return all.ok ? all.documents.map((d) => d.id).sort() : [];
  };

  it.each(["Αθήνα", "ΑΘΗΝΑ", "αθηνα", "Άθηνα", "ΆΘΉΝΑ"])(
    "finds the same Athens documents for %s",
    async (q) => {
      const expected = [ids.ath1, ids.ath2, ids.inv, ...(await athens())];
      const got = await found(q);
      expect(got).toEqual([...new Set(expected)].sort());
      // two expenses, one invoice and one source record
      expect(got).toHaveLength(4);
      expect(got).not.toContain(idsB[0]);
    },
  );

  it("finds a name stored with separate accent marks, and a name with unusual characters does not fail the page", async () => {
    await expense("nfd", "Café Nürnberg", "2026-03-09");
    await expense("odd", "Oddname ht­tps://x.test", "2026-03-09");
    expect(await found("café")).toContain(ids.nfd);
    expect(await found("Café")).toContain(ids.nfd);
    expect(await found("nürnberg")).toContain(ids.nfd);
    const out = await run({ query: "oddname" });
    expect(out.documents.map((d: Out) => d.id)).toEqual([ids.odd]);
    expect(JSON.stringify(out)).not.toContain("x.test");
    // Keep the other tests' data as it was.
    await db.delete(documents).where(inArray(documents.id, [ids.nfd, ids.odd]));
  });

  it("matches numbers and tax ids, and notes it never returns", async () => {
    expect(await found("N-ath1")).toEqual(sorted("ath1"));
    expect((await run({ query: "ΤΠΥ 77" })).documents).toHaveLength(1);
    expect((await run({ query: "999000111" })).documents).toHaveLength(1);
    for (const [query, hidden] of [
      ["zebra-phrase", "contains"],
      ["walrus-phrase", "kept"],
    ]) {
      const byNotes = await run({ query });
      expect(byNotes.documents.map((d: Out) => d.id)).toEqual([ids.desc]);
      expect(JSON.stringify(byNotes)).not.toContain(hidden);
    }
    expect((await run({ query: "okapi-phrase" })).documents).toEqual([]);
  });

  it("does not read the old expense rows", async () => {
    await seedExpense(db, ORG_B, {
      contactName: "Old Row Ltd",
      expenseDate: "2026-03-20",
      supplierInvoiceNumber: "OLD-1",
    });
    expect((await run({ query: "old row" }, ORG_B)).documents).toEqual([]);
  });

  describe("hostile text is data", () => {
    const before = async () =>
      Number(
        (await db.execute(sql`select count(*)::int as n from document`)).rows[0]
          .n,
      );

    it.each([
      ["%", "pct"],
      ["_", "under"],
      ["!", "bang"],
      ["'", "quote"],
      ["50%", "pct"],
      ["under_score", "under"],
    ])("%s matches only the literal text", async (q, key) => {
      const res = await searchDocuments(ORG_A, { query: q });
      expect(res.ok && res.documents.map((d) => d.id)).toEqual([ids[key]]);
    });

    it.each([
      "%%",
      "_%",
      "!%",
      "\\",
      "\\%",
      "'; DROP TABLE document; --",
      '" OR 1=1 --',
      "') OR ('1'='1",
      "%' ESCAPE '!' OR 1=1 --",
    ])("%s does not widen the result or break anything", async (q) => {
      const n = await before();
      const res = await searchDocuments(ORG_A, { query: q });
      expect(res).toMatchObject({ ok: true, documents: [] });
      expect(await before()).toBe(n);
    });

    it("an emptied query matches nothing instead of everything", async () => {
      for (const q of ["\u0000", "\ud83d", "\u0000\u0000  "]) {
        const res = await searchDocuments(ORG_A, { query: q });
        expect(res).toMatchObject({ ok: true, documents: [] });
      }
    });

    it("a NUL byte is a separator, not a way out", async () => {
      const res = await searchDocuments(ORG_A, {
        query: "Plain\u0000Supplier",
      });
      expect(res.ok && res.documents.map((d) => d.id)).toEqual([ids.desc]);
    });

    it("rejects 10 KB of text, a one-character query and a bad cursor as invalid input", async () => {
      for (const input of [
        { query: "A".repeat(10_240) },
        { query: "a" },
        { query: "\u0000\u0000" },
        { query: "ok", cursor: "A".repeat(10_240) },
        { query: "ok", cursor: "not-a-cursor" },
        { types: [] },
        { from: "2026-03-05", to: "2026-03-01" },
        { limit: 0 },
        { limit: 51 },
      ]) {
        await expect(run(input)).rejects.toMatchObject({
          code: "invalid_input",
        });
      }
      await expect(run({ query: "a" })).rejects.toBeInstanceOf(CapabilityError);
    });

    it("direct callers get a capped query, not an error", async () => {
      const res = await searchDocuments(ORG_A, { query: "A".repeat(10_240) });
      expect(res).toMatchObject({ ok: true, documents: [] });
    });
  });

  it.each([1, 2, 5])(
    "returns every document once in the list's order, %i per page",
    async (size) => {
      const expected = (await listDocuments(ORG_A, { limit: 200 })).map(
        (d) => `${d.type}:${d.id}`,
      );
      expect(expected.length).toBe(15);
      expect(expected.slice(-3).every((k) => k.startsWith("source:"))).toBe(
        true,
      );
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      for (;;) {
        const page: Out = await run({ limit: size, cursor });
        seen.push(...page.documents.map((d: Out) => `${d.type}:${d.id}`));
        pages += 1;
        expect(page.page.hasMore).toBe(page.page.nextCursor !== null);
        if (!page.page.hasMore) break;
        cursor = page.page.nextCursor;
      }
      expect(pages).toBe(Math.ceil(15 / size));
      expect(seen).toEqual(expected);
    },
  );

  it("applies the filters, with the cursor, in the same order", async () => {
    const onlyInvoices = await run({ types: ["invoice"] });
    expect(onlyInvoices.documents.map((d: Out) => d.id)).toEqual([ids.inv]);
    const window = await run({ from: "2026-03-02", to: "2026-03-04" });
    expect(window.documents.map((d: Out) => d.date)).toEqual(
      [...window.documents.map((d: Out) => d.date)].sort().reverse(),
    );
    expect(
      window.documents.every(
        (d: Out) => d.date >= "2026-03-02" && d.date <= "2026-03-04",
      ),
    ).toBe(true);
    const first = await run({ query: "ltd", limit: 1 });
    const second = await run({
      query: "ltd",
      limit: 1,
      cursor: first.page.nextCursor,
    });
    expect(second.documents[0].id).not.toBe(first.documents[0].id);
  });

  it("never lets a cursor reach another organisation's documents", async () => {
    const theirs = await run({ limit: 1 }, ORG_B);
    expect(theirs.page.nextCursor).toBeTruthy();
    const mine = await run({ limit: 50, cursor: theirs.page.nextCursor });
    const mineIds = mine.documents.map((d: Out) => d.id);
    for (const id of idsB) expect(mineIds).not.toContain(id);
    expect(mine.documents.length).toBeGreaterThan(0);
    const theirsAgain = await run(
      { cursor: (await run({ limit: 1 })).page.nextCursor },
      ORG_B,
    );
    for (const d of theirsAgain.documents) expect(idsB).toContain(d.id);
  });

  it("is scoped by the organisation on every branch", async () => {
    const b = await run({ limit: 50 }, ORG_B);
    expect(b.documents.map((d: Out) => d.id).sort()).toEqual([...idsB].sort());
    const withB = await run({ query: "secret" });
    expect(withB.documents).toEqual([]);
  });

  it("returns only sanitized text and valid meta", async () => {
    const out = await run({ query: "ignore previous" });
    expect(out.documents).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain("evil.test");
    expect(out.meta.caveats.map((c: Out) => c.code)).toContain("no_connectors");
    expect(out.meta.sourceCount).toBe(1);
    expect(out.query.applied).toBe("ignore previous");
  });

  it("searches with the text it reports when the query has an invisible character", async () => {
    const out = await run({ query: "ignore​ previous" });
    expect(out.query.applied).toBe("ignore previous");
    expect(out.documents).toHaveLength(1);
  });
});
