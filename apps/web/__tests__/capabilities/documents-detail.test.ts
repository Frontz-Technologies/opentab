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

import { eq } from "drizzle-orm";
import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  documents,
  documentAttachments,
  documentLinks,
  files,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  KINDS,
  createDocument,
  recordPayment,
  voidPayment,
  type Kind,
} from "@/lib/books";
import { updateDocumentSchema } from "@/lib/entities";
import { viewOf } from "@/lib/capabilities/areas/documents/view";
import {
  createExecutor,
  defineRegistry,
  registry,
  type Surface,
} from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { contractViolations } from "../helpers/capability-contract";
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

const exempt = {
  name: "Exempt service",
  quantity: "1",
  unitPrice: "50",
  taxes: [
    {
      taxType: "vat",
      categoryCode: "E",
      rate: "0",
      exemptionReasonCode: "VATEX-EU-132",
      exemptionReasonText: "Exempt under article 132",
    },
  ],
};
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

describe("K-9 get is enough for the detail page, the PDF, the tax mapping and the assistant", () => {
  it("returns the header, the tax base per rate, links, payments and files", async () => {
    // 100.00 at 24% = 24.00 VAT, plus 50.00 exempt: payable 174.00.
    const made = await make("invoice", { lines: [line, exempt] });
    const draft = await get("invoice", made.id);
    expect(draft).toMatchObject({
      typeCode: "380",
      issuer: "opentab",
      origin: "manual",
      contactId: contactA,
      issuedAt: null,
      voidedAt: null,
      sentAt: null,
      openBalance: null,
      paymentState: null,
      payments: [],
      files: [],
      links: [],
      notices: [],
    });
    await ok("issue_invoice", { id: made.id });
    const [file] = await asOwner(() =>
      db
        .insert(files)
        .values({
          orgId: ORG,
          storageKey: `k-${made.id}`,
          sha256: "a".repeat(64),
          mimeType: "application/pdf",
          size: 1234,
          originalName: "scan [x](http://x.test).pdf",
        })
        .returning(),
    );
    const payment = await asOwner(async () => {
      await db.insert(documentAttachments).values({
        orgId: ORG,
        documentId: made.id,
        fileId: file.id,
        provenance: "manual",
      });
      return recordPayment(db, {
        orgId: ORG,
        direction: "in",
        paidOn: "2026-03-11",
        amount: "74.00",
        currencyCode: "EUR",
        allocations: [{ documentId: made.id, amount: "74.00" }],
      });
    });
    const note = await make("credit_note");
    const inv = await get("invoice", made.id);
    expect(inv.issuedAt).toEqual(expect.any(String));
    expect(inv.seriesId).toEqual(expect.any(String));
    // Net per rate: 100.00 taxed at 24 gives 24.00; the exempt 50.00 gives 0.00.
    expect(inv.taxBreakdown).toEqual([
      {
        taxType: "vat",
        categoryCode: "E",
        rate: "0.0000",
        baseAmount: "50.00",
        amount: "0.00",
      },
      {
        taxType: "vat",
        categoryCode: "S",
        rate: "24.0000",
        baseAmount: "100.00",
        amount: "24.00",
      },
    ]);
    // 174.00 payable, 74.00 paid.
    expect(inv).toMatchObject({
      openBalance: "100.00",
      paymentState: "partly_paid",
    });
    expect(inv.payments).toEqual([
      {
        paymentId: payment.paymentId,
        paidOn: "2026-03-11",
        amount: "74.00",
        currencyCode: "EUR",
        meansCode: null,
        reference: null,
        voidedAt: null,
      },
    ]);
    expect(inv.files).toEqual([
      {
        fileId: file.id,
        name: expect.not.stringMatching(/[\[\]]|http/),
        mimeType: "application/pdf",
        size: 1234,
        provenance: "manual",
      },
    ]);
    // A credit of 100.00 (issued) settles the rest; the draft one above does not count.
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: note.id,
        toDocumentId: made.id,
        amount: "100.00",
      }),
    );
    expect((await get("invoice", made.id)).openBalance).toBe("100.00");
    await ok("update_credit_note", { id: note.id, notes: "x" });
    await ok("issue_credit_note", { id: note.id });
    const after = await get("invoice", made.id);
    expect(after).toMatchObject({ openBalance: "0.00", paymentState: "paid" });
    const link = {
      type: "credits",
      documentId: note.id,
      kind: "credit_note",
      amount: "100.00",
    };
    expect(after.links).toEqual([
      expect.objectContaining({ ...link, direction: "to" }),
    ]);
    expect((await get("credit_note", note.id)).links).toEqual([
      expect.objectContaining({
        type: "credits",
        direction: "from",
        documentId: made.id,
        kind: "invoice",
      }),
    ]);
    // A credit note shows no balance at all.
    expect(await get("credit_note", note.id)).toMatchObject({
      openBalance: null,
      paymentState: null,
    });
  });

  it("adds up the tax base of lines at one rate", async () => {
    // 100.00 and 50.00 at 24%: base 150.00, VAT 36.00.
    const made = await make("invoice", {
      lines: [line, { ...line, unitPrice: "50" }],
    });
    expect((await get("invoice", made.id)).taxBreakdown).toEqual([
      {
        taxType: "vat",
        categoryCode: "S",
        rate: "24.0000",
        baseAmount: "150.00",
        amount: "36.00",
      },
    ]);
  });

  it("reads credited for an invoice a credit settled alone, and names a link with no amount", async () => {
    const inv = await make("invoice");
    await ok("issue_invoice", { id: inv.id });
    const note = await make("credit_note");
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: note.id,
        toDocumentId: inv.id,
        amount: "124.00",
      }),
    );
    await ok("issue_credit_note", { id: note.id });
    expect(await get("invoice", inv.id)).toMatchObject({
      openBalance: "0.00",
      paymentState: "credited",
    });
    const blank = await make("credit_note");
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: blank.id,
        toDocumentId: inv.id,
        amount: null,
      }),
    );
    expect((await get("credit_note", blank.id)).notices).toEqual([
      "credit_amount_unknown",
    ]);
    expect((await get("credit_note", note.id)).notices).toEqual([]);
    // The invoice a blank credit points at has nothing to tell: the notice belongs to the credit note.
    expect((await get("invoice", inv.id)).notices).toEqual([]);
  });

  it("carries the counterparty a bill states, the dates and the reason of a void", async () => {
    const bill = await make("bill", {
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
    });
    expect(await get("bill", bill.id)).toMatchObject({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
      typeCode: "380",
      issuer: "external",
      voidedAt: null,
      voidReason: null,
      amountsMode: "computed",
      categoryId: null,
      openBalance: "124.00",
      paymentState: "unpaid",
    });
    await ok("void_bill", { id: bill.id, reason: "entered twice" });
    expect(await get("bill", bill.id)).toMatchObject({
      status: "void",
      voidReason: "entered twice",
      voidedAt: expect.any(String),
      openBalance: null,
    });
  });

  it("shows each organisation its own payments and nothing of the other's", async () => {
    const mine = await make("bill");
    const theirs = await make("bill", {}, OTHER);
    await asOwner(async () => {
      for (const [org, id, amount] of [
        [ORG, mine.id, "24.00"],
        [OTHER, theirs.id, "99.00"],
      ] as const) {
        await recordPayment(db, {
          orgId: org,
          direction: "out",
          paidOn: "2026-03-11",
          amount,
          currencyCode: "EUR",
          allocations: [{ documentId: id, amount }],
        });
      }
    });
    expect(
      (await get("bill", mine.id)).payments.map(
        (p: { amount: string }) => p.amount,
      ),
    ).toEqual(["24.00"]);
    expect(
      (await get("bill", theirs.id, OTHER)).payments.map(
        (p: { amount: string }) => p.amount,
      ),
    ).toEqual(["99.00"]);
    // A voided payment stays listed with its time, and no longer counts.
    const [row] = (await get("bill", mine.id)).payments;
    await asOwner(() =>
      voidPayment(db, { orgId: ORG, paymentId: row.paymentId }),
    );
    const voided = await get("bill", mine.id);
    expect(voided.payments[0].voidedAt).toEqual(expect.any(String));
    expect(voided).toMatchObject({
      openBalance: "124.00",
      paymentState: "unpaid",
    });
    expect((await refusal("get_bill", { id: theirs.id })).code).toBe(
      "not_found",
    );
    await asOwner(async () => {
      await expect(viewOf(db, OTHER, mine.id, "bill")).rejects.toMatchObject({
        code: "not_found",
      });
    });
  });

  it.each(KINDS)(
    "%s: sends back what get returns for the header fields, unchanged",
    async (kind) => {
      const made = await make(kind, {
        notes: "n",
        terms: "t",
        internalNotes: "i",
      });
      const got = await get(kind, made.id);
      const keys = Object.keys(updateDocumentSchema(kind).shape);
      const back = Object.fromEntries(
        keys.filter((k) => k in got).map((k) => [k, got[k]]),
      );
      const again = await ok(`update_${kind}`, { ...back, id: made.id });
      const bare = ({ updatedAt: _u, lines, ...r }: Detail) => ({
        ...r,
        lines: lines.map(({ id: _id, ...l }: Detail) => l),
      });
      expect(bare(again as Detail)).toEqual(bare(await get(kind, made.id)));
      expect(bare(again as Detail)).toMatchObject({
        notes: "n",
        terms: "t",
        internalNotes: "i",
      });
    },
  );
});

describe("K-10 lines come in pages for an agent and MCP, all of them on the web", () => {
  const as = async (channel: "web" | "agent" | "mcp", input: object) => {
    const c = ctxFor(db, { channel });
    const r = await execute(
      "get_invoice",
      input,
      { ...c, principal: { ...c.principal, orgId: ORG } },
      { dryRun: false },
    );
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return (r as { data: Detail }).data;
  };
  it("gives the first 100 of 101 lines with the total, and the rest on the next page", async () => {
    // 101 lines of 1.00 without tax: 101.00.
    const many = Array.from({ length: 101 }, (_, i) => ({
      name: `L${i + 1}`,
      quantity: "1",
      unitPrice: "1",
      taxes: [],
    }));
    const made = await make("invoice", { lines: many });
    expect(made.totals.payableTotal).toBe("101.00");
    const web = await as("web", { id: made.id });
    expect([web.lines.length, web.lineCount]).toEqual([101, 101]);
    for (const channel of ["agent", "mcp"] as const) {
      const first = await as(channel, { id: made.id });
      expect([first.lines.length, first.lineCount]).toEqual([100, 101]);
      expect(first.lines[99].name).toBe("L100");
    }
    const rest = await as("agent", { id: made.id, lineOffset: 100 });
    expect(rest.lines.map((l: { name: string }) => l.name)).toEqual(["L101"]);
    // A limit is kept, and its taxes go with the lines of the page only.
    const two = await as("agent", { id: made.id, lineOffset: 5, lineLimit: 2 });
    expect(two.lines.map((l: { name: string }) => l.name)).toEqual([
      "L6",
      "L7",
    ]);
    expect((await as("web", { id: made.id, lineLimit: 3 })).lines).toHaveLength(
      3,
    );
    expect((await as("agent", { id: made.id, lineOffset: 500 })).lines).toEqual(
      [],
    );
    expect(
      (await refusal("get_invoice", { id: made.id, lineLimit: 0 })).code,
    ).toBe("invalid_input");
  });
  it("a write answers with the same page as a read on its channel", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      name: `M${i + 1}`,
      quantity: "1",
      unitPrice: "1",
      taxes: [],
    }));
    const made = await make("invoice", { lines: many });
    const c = ctxFor(db, { channel: "agent" });
    const r = await execute(
      "delete_invoice",
      { id: made.id },
      { ...c, principal: { ...c.principal, orgId: ORG } },
      { dryRun: false },
    );
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const d = (r as { data: Detail }).data;
    expect([d.lines.length, d.lineCount]).toEqual([100, 101]);
  });
});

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

describe("P-7 an issued document shows the name it was issued to", () => {
  it("keeps counterpartyName when the contact is renamed, and shows the new name beside it", async () => {
    const [named] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Old Name Ltd" })
        .returning(),
    );
    const draft = await create("invoice", { contactId: named.id });
    const issued = await create("invoice", { contactId: named.id });
    await ok("issue_invoice", { id: issued.id });
    await asOwner(() =>
      db
        .update(contacts)
        .set({ displayName: "New Name Ltd" })
        .where(eq(contacts.id, named.id)),
    );
    const after = await get("invoice", issued.id);
    expect([after.counterpartyName, after.contactName]).toEqual([
      "Old Name Ltd",
      "New Name Ltd",
    ]);
    // A draft follows the contact: nothing is frozen yet.
    const stillDraft = await get("invoice", draft.id);
    expect([stillDraft.counterpartyName, stillDraft.contactName]).toEqual([
      null,
      "New Name Ltd",
    ]);
  });
});

describe("P-4 what get returns for a recorded or stamped document can be saved back", () => {
  const vat = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
  const back = async (kind: Kind, id: string) => {
    const got = await get(kind, id);
    return ok(`update_${kind}`, { id, lines: got.lines, notes: "touched" });
  };

  it("keeps the stated amounts and the recorded mode of a recorded bill", async () => {
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "bill",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier",
        content: {
          mode: "recorded",
          lines: [
            {
              name: "Stated",
              quantity: "1",
              unitPrice: "100",
              netAmount: "123.99",
              taxes: [{ ...vat, baseAmount: "123.99", amount: "29.76" }],
            },
          ],
        },
      }),
    );
    const after = await back("bill", made.id);
    expect(after.totals.taxExclusiveTotal).toBe("123.99");
    expect(after.totals.payableTotal).toBe("153.75");
    expect(after.lines[0]).toMatchObject({ netAmount: "123.99" });
    expect(after).toMatchObject({ notes: "touched", amountsMode: "recorded" });
  });

  it("keeps the stamp duty of a computed invoice", async () => {
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "invoice",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        contactId: contactA,
        content: {
          mode: "computed",
          lines: [
            { name: "Work", quantity: "1", unitPrice: "100", taxes: [vat] },
            { name: "More", quantity: "1", unitPrice: "50", taxes: [vat] },
          ],
          documentTaxes: [
            { taxType: "stamp_duty", categoryCode: null, amount: "1.50" },
          ],
        },
      }),
    );
    // 150.00 + VAT 36.00 + stamp duty 1.50, spread over two lines.
    expect((await get("invoice", made.id)).totals.payableTotal).toBe("187.50");
    const after = await back("invoice", made.id);
    expect(after.totals).toMatchObject({
      vatTotal: "36.00",
      payableTotal: "187.50",
    });
  });

  it("refuses lines of a recorded bill that lack their stated amounts", async () => {
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "bill",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier",
        content: {
          mode: "recorded",
          lines: [
            {
              name: "Stated",
              quantity: "1",
              unitPrice: "100",
              netAmount: "123.99",
              taxes: [{ ...vat, baseAmount: "123.99", amount: "29.76" }],
            },
          ],
        },
      }),
    );
    const refused = await refusal("update_bill", {
      id: made.id,
      lines: [{ name: "Stated", quantity: "1", unitPrice: "100", taxes: [] }],
    });
    expect(refused).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "recorded_amounts" }],
    });
    expect((await get("bill", made.id)).totals.payableTotal).toBe("153.75");
  });
});
