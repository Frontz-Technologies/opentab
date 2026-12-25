import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The rate lookup is an outside call: here USD is worth 0.92 EUR, GBP has no rate.
const { getFxRate, held } = vi.hoisted(() => ({
  getFxRate: vi.fn(),
  held: { db: undefined as unknown },
}));
vi.mock("@/lib/fx", () => ({
  getFxRate,
  isCurrencySupported: (c: string) => ["EUR", "USD", "GBP"].includes(c),
}));
// `prepare` reads in its own short scope; the test database stands in for the pool.
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        held.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});

import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { contacts, organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS, type Kind } from "@/lib/books";
import {
  createExecutor,
  defineRegistry,
  type Surface,
} from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const ALL: Surface[] = ["web", "agent", "mcp"];
const caps = KINDS.flatMap((k) =>
  documentKindCapabilities(k, { surfaces: ALL }),
);
const execute = createExecutor(defineRegistry(documentArea.entities, caps));

let db: Db;
let teardown: () => Promise<void>;
let contactA: string;
let contactB: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db.insert(organisations).values({
    id: OTHER,
    name: "Other",
    slug: "other",
    defaultCurrency: "EUR",
  });
  const rows = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Client A" },
      { orgId: OTHER, displayName: "Client B" },
    ])
    .returning();
  [contactA, contactB] = rows.map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => {
  getFxRate.mockImplementation(async (_d: Date, from: string) =>
    from === "USD"
      ? {
          kind: "Hit",
          value: { rate: 0.92, effectiveDate: new Date(), source: "test" },
        }
      : { kind: "NoRateAvailable" },
  );
  return asRole(db as unknown as TestDatabase, "opentab_app");
});
afterEach(() => resetRole(db as unknown as TestDatabase));

/** Setup that the runtime role may not do (periods, reading the outbox). */
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}

type Doc = {
  id: string;
  status: string;
  number: string | null;
  allowedActions: string[];
  totals: Record<string, string>;
  contactName: string | null;
  lines: unknown[];
  paymentId?: string;
  notice?: string | null;
};

const ctx = (org = ORG) => {
  const c = ctxFor(db);
  return { ...c, principal: { ...c.principal, orgId: org } };
};
const run = (name: string, input: unknown, org = ORG, dryRun = false) =>
  execute(name, input, ctx(org), { dryRun });
async function ok(name: string, input: unknown, org = ORG): Promise<Doc> {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Doc }).data;
}
async function refusal(name: string, input: unknown, org = ORG) {
  const r = await run(name, input, org);
  expect(r.ok).toBe(false);
  return (
    r as {
      error: {
        code: string;
        message: string;
        issues?: { message: string }[];
        nextActions?: string[];
      };
    }
  ).error;
}

const line = {
  name: "Work",
  quantity: "1",
  unitPrice: "100",
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
};
const dates = { issueDate: "2026-03-10", currencyCode: "EUR", lines: [line] };
const sale = () => ({ ...dates, contactId: contactA });
const purchase = () => ({ ...dates, counterpartyName: "Supplier" });

/** Create input and what a new document of the kind allows. */
const NEW: Record<Kind, [() => object, string[]]> = {
  invoice: [sale, ["update", "delete", "issue", "send"]],
  debit_note: [sale, ["update", "delete", "issue", "send"]],
  credit_note: [
    () => ({ ...sale(), reason: "return" }),
    ["update", "delete", "issue", "send"],
  ],
  proforma: [sale, ["update", "delete", "issue"]],
  quote: [
    () => ({ ...sale(), validUntil: "2026-04-10" }),
    ["update", "delete", "send"],
  ],
  bill: [purchase, ["update", "record_payment", "void"]],
  supplier_credit: [purchase, ["update", "void"]],
};
const create = (kind: Kind, over: object = {}, org = ORG) =>
  ok(`create_${kind}`, { ...NEW[kind][0](), ...over }, org);

type Detail = Omit<Doc, "lines"> & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const get = async (kind: Kind, id: string, org = ORG, input: object = {}) =>
  (await ok(`get_${kind}`, { id, ...input }, org)) as Detail;
const EXTRA: Partial<Record<Kind, object>> = {
  credit_note: { reason: "return" },
  quote: { validUntil: "2026-04-10" },
};
const make = (kind: Kind, over: object = {}, org = ORG) =>
  ok(
    `create_${kind}`,
    {
      ...(kind === "bill" || kind === "supplier_credit" ? purchase() : sale()),
      ...EXTRA[kind],
      ...over,
    },
    org,
  );

type Found = {
  items: (Detail & { id: string })[];
  total: number;
  nextCursor: string | null;
};
const search = async (name: string, input: object = {}, org = ORG) => {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Found }).data;
};
const idsOf = (f: Found) => f.items.map((i) => i.id);

describe("K-11, K-16 search finds documents of one kind, one page at a time", () => {
  it("filters by kind, status, contact and text, and answers the total of the filter", async () => {
    const [mine] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Search Client" })
        .returning(),
    );
    const a = await create("invoice", { contactId: mine.id });
    const issued = await create("invoice", { contactId: mine.id });
    await ok("issue_invoice", { id: issued.id });
    const bill = await create("bill", { counterpartyName: "Zeta Supplies" });
    const quote = await create("quote");
    expect(
      idsOf(await search("search_invoices", { contactId: mine.id })).sort(),
    ).toEqual([a.id, issued.id].sort());
    const onlyIssued = await search("search_invoices", {
      status: "issued",
      contactId: mine.id,
    });
    expect(idsOf(onlyIssued)).toEqual([issued.id]);
    expect(onlyIssued.total).toBe(1);
    expect(onlyIssued.items[0]).toMatchObject({
      status: "issued",
      openBalance: "124.00",
      paymentState: "unpaid",
    });
    expect(
      idsOf(await search("search_invoices", { query: "search client" })),
    ).toHaveLength(2);
    expect(idsOf(await search("search_bills", { query: "ZETA" }))).toEqual([
      bill.id,
    ]);
    // The kind decides: the bill and the quote never turn up among invoices.
    const all = idsOf(await search("search_invoices"));
    expect(all).not.toContain(bill.id);
    expect(all).not.toContain(quote.id);
    // A % or _ in the text is not a wildcard.
    expect((await search("search_bills", { query: "%" })).total).toBe(0);
    expect((await search("search_bills", { query: "Z_ta" })).total).toBe(0);
  });

  it("names the statuses of the kind when one is unknown", async () => {
    const bad = await refusal("search_invoices", { status: "booked" });
    expect(bad).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "unknown_status" }],
    });
    expect(bad.message).toContain("draft, issued, void");
    const quote = await refusal("search_quotes", { status: "issued" });
    expect(quote.message).toContain(
      "draft, sent, accepted, rejected, converted",
    );
    expect(
      (await refusal("search_bills", { status: "draft" })).message,
    ).toContain("booked, void");
  });

  it("takes an inclusive date range and refuses an inverted one", async () => {
    const march = await create("invoice", { issueDate: "2026-03-10" });
    const april = await create("invoice", { issueDate: "2026-04-10" });
    const from = await search("search_invoices", { from: "2026-04-10" });
    expect(idsOf(from)).toContain(april.id);
    expect(idsOf(from)).not.toContain(march.id);
    const only = await search("search_invoices", {
      from: "2026-03-10",
      to: "2026-03-10",
    });
    expect(idsOf(only)).toContain(march.id);
    expect(idsOf(only)).not.toContain(april.id);
    const inverted = await refusal("search_invoices", {
      from: "2026-04-10",
      to: "2026-03-10",
    });
    expect(inverted).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "date_range" }],
    });
  });

  it("pages with a cursor: every document once, the same total on each page", async () => {
    const made = [] as string[];
    for (let i = 0; i < 5; i++) {
      made.push(
        (await create("supplier_credit", { issueDate: `2026-05-0${i + 1}` }))
          .id,
      );
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Found = await search("search_supplier_credits", {
        limit: 2,
        from: "2026-05-01",
        to: "2026-05-31",
        ...(cursor && { cursor }),
      });
      expect(page.total).toBe(5);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...idsOf(page));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    // Newest first, no document twice, none missed.
    expect(seen).toEqual([...made].reverse());
    expect(
      (await refusal("search_supplier_credits", { cursor: "not-a-cursor" }))
        .issues,
    ).toEqual([expect.objectContaining({ message: "bad_cursor" })]);
    for (const limit of [0, 51]) {
      expect((await refusal("search_invoices", { limit })).code).toBe(
        "invalid_input",
      );
    }
  });

  it("shows each organisation its own documents and nothing of the other's", async () => {
    const mine = await create("invoice", { contactId: contactA });
    const theirs = await create("invoice", { contactId: contactB }, OTHER);
    const found = await search("search_invoices");
    // Always runs: the other organisation's document is in neither the items nor the total.
    expect(idsOf(found)).toContain(mine.id);
    expect(idsOf(found)).not.toContain(theirs.id);
    const total = (await search("search_invoices", {}, OTHER)).total;
    expect(idsOf(await search("search_invoices", {}, OTHER))).toEqual([
      theirs.id,
    ]);
    expect(total).toBe(1);
    // Another organisation's contact finds nothing here.
    expect(
      (await search("search_invoices", { contactId: contactB })).total,
    ).toBe(0);
    expect((await search("search_invoices", { query: "Client B" })).total).toBe(
      0,
    );
  });

  it("is offered to the accountant (a read) and carries each row's allowed actions", async () => {
    const made = await create("invoice");
    const found = await search("search_invoices");
    const row = found.items.find((i) => i.id === made.id)!;
    expect(row.allowedActions).toEqual(expect.arrayContaining(["issue"]));
    const c = ctxFor(db, { role: "accountant" });
    const r = await execute(
      "search_invoices",
      {},
      { ...c, principal: { ...c.principal, orgId: ORG } },
      { dryRun: false },
    );
    expect(r.ok).toBe(true);
  });
});

describe("AA-3 search folds accents and capitals", () => {
  it("finds Greek and Latin names whatever the case or accent, in both organisations apart", async () => {
    const [greek, german] = await asOwner(() =>
      db
        .insert(contacts)
        .values([
          { orgId: ORG, displayName: "Παπαδόπουλος Α.Ε." },
          { orgId: ORG, displayName: "Zürcher & Söhne" },
        ])
        .returning(),
    );
    await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: OTHER, displayName: "Παπαδόπουλος Others" }),
    );
    const g = await make("invoice", { contactId: greek.id });
    const m = await make("invoice", { contactId: german.id });
    const b = await make("bill", { counterpartyName: "ΕΛΛΗΝΙΚΑ Ξενοδοχεία" });
    for (const query of [
      "ΠΑΠΑΔΟΠΟΥΛΟΣ",
      "παπαδοπουλος",
      "Παπαδόπουλος",
      "πΑπΑδ",
    ]) {
      expect(idsOf(await search("search_invoices", { query })), query).toEqual([
        g.id,
      ]);
    }
    for (const query of ["zurcher", "ZÜRCHER", "sohne"]) {
      expect(idsOf(await search("search_invoices", { query })), query).toEqual([
        m.id,
      ]);
    }
    expect(
      idsOf(await search("search_bills", { query: "ελληνικα ξενοδοχεια" })),
    ).toEqual([b.id]);
    // A number is found in any case, and % or _ stay plain characters.
    const no = (await get("invoice", g.id)).number ?? "";
    expect(no).toBe("");
    await ok("issue_invoice", { id: g.id });
    const issued = (await get("invoice", g.id)).number as string;
    expect(
      idsOf(await search("search_invoices", { query: issued.toLowerCase() })),
    ).toEqual([g.id]);
    expect((await search("search_invoices", { query: "%" })).total).toBe(0);
    expect((await search("search_invoices", { query: "_" })).total).toBe(0);
    // The other organisation's contact is not found from this one, and the total is the filter's.
    const theirs = await search("search_invoices", { query: "Others" });
    expect(theirs.total).toBe(0);
    expect(
      (await search("search_invoices", { query: "παπαδ" }, OTHER)).total,
    ).toBe(0);
  });
});

describe("AA-6 search pages", () => {
  it("a page past the end still gives the real total", async () => {
    const [c] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Past The End" })
        .returning(),
    );
    for (let i = 0; i < 3; i++) await make("invoice", { contactId: c.id });
    const past = Buffer.from(
      JSON.stringify(["1999-01-01", "00000000-0000-4000-8000-000000000000"]),
    ).toString("base64url");
    const page = await search("search_invoices", {
      contactId: c.id,
      cursor: past,
    });
    expect([page.items, page.total, page.nextCursor]).toEqual([[], 3, null]);
    const beyond = Buffer.from(
      JSON.stringify(["2026-03-10", "00000000-0000-4000-8000-000000000000"]),
    ).toString("base64url");
    // Same date, an id that sorts before every real one: nothing follows, but 3 documents match.
    const end = await search("search_invoices", {
      contactId: c.id,
      cursor: beyond,
    });
    expect([end.items.length, end.total]).toEqual([0, 3]);
  });
});
