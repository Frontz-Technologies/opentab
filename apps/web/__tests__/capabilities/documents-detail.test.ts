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
  columnRate: (r: number) => r.toFixed(8),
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
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contactIdentifiers,
  contacts,
  countryIntegrationSubmissions,
  documents,
  documentAttachments,
  expenseCategories,
  expenseGroups,
  documentLinks,
  files,
  organisations,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  KINDS,
  createDocument,
  createDocumentLink,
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
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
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
      exemptionReasonCode: "VATEX-EU-132-1C",
      exemptionReasonText: "Exempt under article 132",
    },
  ],
};
type Detail = Omit<Doc, "lines"> & Record<string, any>;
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
      notices: ["counterparty_tax_id_missing"],
    });
    await ok("issue_invoice", { id: made.id });
    const [file] = await asOwner(() =>
      db
        .insert(files)
        .values({
          storedAt: new Date(),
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
        paymentAmount: "74.00",
        currencyCode: "EUR",
        meansCode: null,
        reference: null,
        voidedAt: null,
        origin: "manual",
        proof: null,
      },
    ]);
    expect(inv.files).toEqual([
      {
        fileId: file.id,
        name: "scan [x](http://x.test).pdf",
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
      "counterparty_tax_id_missing",
    ]);
    expect((await get("credit_note", note.id)).notices).not.toContain(
      "credit_amount_unknown",
    );
    // The invoice a blank credit points at tells it too: its credited amount is not known.
    expect((await get("invoice", inv.id)).notices).toContain(
      "credit_amount_unknown",
    );
  });

  it("carries the counterparty a bill states, the dates and the reason of a void", async () => {
    const bill = await make("bill", {
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
    });
    expect(await get("bill", bill.id)).toMatchObject({
      counterpartyTaxId: "123456789",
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

  it("names a bill without a supplier, and no other bill", async () => {
    const bare = await make("bill");
    const named = await make("bill");
    await asOwner(() =>
      db
        .update(documents)
        .set({ contactId: null, counterpartyName: " " })
        .where(eq(documents.id, bare.id)),
    );
    await asOwner(() =>
      db
        .update(documents)
        .set({ contactId: null, counterpartyName: "Rent Ltd" })
        .where(eq(documents.id, named.id)),
    );
    expect((await get("bill", bare.id)).notices).toEqual(["supplier_missing"]);
    expect((await get("bill", named.id)).notices).toEqual([]);
  });

  describe("a bill without a supplier whose credit is corrected stays open and says so", () => {
    /** 124.00, paid 74.40, credited 49.60: nothing open, and no supplier. */
    const bareBill = async () => {
      const bill = await make("bill");
      const credit = await make("supplier_credit");
      await asOwner(async () => {
        await db.insert(documentLinks).values({
          orgId: ORG,
          type: "credits",
          fromDocumentId: credit.id,
          toDocumentId: bill.id,
          amount: "49.60",
        });
        await recordPayment(db, {
          orgId: ORG,
          direction: "out",
          paidOn: "2026-03-11",
          amount: "74.40",
          currencyCode: "EUR",
          allocations: [{ documentId: bill.id, amount: "74.40" }],
        });
        await db
          .update(documents)
          .set({ contactId: null, counterpartyName: " " })
          .where(eq(documents.id, bill.id));
      });
      expect(await get("bill", bill.id)).toMatchObject({ openBalance: "0.00" });
      return { bill, credit };
    };

    it("a voided credit leaves 49.60 open", async () => {
      const { bill, credit } = await bareBill();
      await ok("void_supplier_credit", { id: credit.id });
      expect(await get("bill", bill.id)).toMatchObject({
        openBalance: "49.60",
        notices: ["supplier_missing"],
      });
    });

    it("a credit re-linked for 20.00 leaves 29.60 open", async () => {
      const { bill, credit } = await bareBill();
      await asOwner(() =>
        createDocumentLink(db, {
          orgId: ORG,
          fromDocumentId: credit.id,
          toDocumentId: bill.id,
          type: "credits",
          amount: "20.00",
        }),
      );
      expect(await get("bill", bill.id)).toMatchObject({
        openBalance: "29.60",
        notices: ["supplier_missing"],
      });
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

  it("views count from the organisation's day; items carry issuer, rate and copy state; pages by number", async () => {
    // The test context's day is 2026-07-15.
    const late = await create("invoice", { dueDate: "2026-07-14" });
    const dueToday = await create("invoice", { dueDate: "2026-07-15" });
    for (const d of [late, dueToday]) await ok("issue_invoice", { id: d.id });
    const overdue = await search("search_invoices", { view: "overdue" });
    expect(idsOf(overdue)).toEqual([late.id]);
    expect(overdue.items[0]).toMatchObject({
      issuer: "opentab",
      exchangeRate: "1.00000000",
      copyStatus: null,
      sentAt: null,
    });
    const open = idsOf(await search("search_invoices", { view: "open" }));
    expect(open).toContain(dueToday.id);
    expect(open).not.toContain(late.id);
    expect(
      (await search("search_invoices", { view: "draft" })).items.every(
        (i) => i.status === "draft",
      ),
    ).toBe(true);
    const all = idsOf(await search("search_invoices"));
    expect(
      idsOf(await search("search_invoices", { offset: 1, limit: 1 })),
    ).toEqual([all[1]]);
    expect(
      await refusal("search_invoices", { offset: 1, cursor: "x" }),
    ).toMatchObject({ code: "invalid_input" });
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
          mode: "computed" as const,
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

describe("AA-1 texts come back as stored, and what get returns changes nothing when sent back", () => {
  const messy = {
    name: "Müller Germany GmbH <b>& Co</b> [x](http://x.test)",
    notes: "Line one\nLine two <i>kept</i> http://x.test",
  };
  it("a purchase document shows its names, notes and line texts as they are stored", async () => {
    const made = await make("bill", {
      counterpartyName: messy.name,
      notes: messy.notes,
      lines: [
        { ...line, name: "Rent [A] <b>", description: "see <u>file</u>" },
      ],
    });
    const got = await get("bill", made.id);
    expect(got.counterpartyName).toBe(messy.name);
    expect(got.notes).toBe(messy.notes);
    expect(got.lines[0]).toMatchObject({
      name: "Rent [A] <b>",
      description: "see <u>file</u>",
    });
    const back = await ok("update_bill", {
      id: made.id,
      counterpartyName: got.counterpartyName,
      notes: got.notes,
      lines: got.lines,
    });
    const after = await get("bill", made.id);
    expect([back.id, after.counterpartyName, after.notes]).toEqual([
      made.id,
      messy.name,
      messy.notes,
    ]);
    expect(after.lines[0]).toMatchObject({
      name: "Rent [A] <b>",
      description: "see <u>file</u>",
    });
  });

  it("an issued sale shows the contact's name as stored, now and frozen", async () => {
    const [c] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Müller Germany GmbH <b>" })
        .returning(),
    );
    const draft = await make("invoice", { contactId: c.id });
    expect((await get("invoice", draft.id)).contactName).toBe(
      "Müller Germany GmbH <b>",
    );
    await ok("issue_invoice", { id: draft.id });
    expect((await get("invoice", draft.id)).counterpartyName).toBe(
      "Müller Germany GmbH <b>",
    );
    const found = await search("search_invoices", { contactId: c.id });
    expect(found.items[0]).toMatchObject({
      contactName: "Müller Germany GmbH <b>",
    });
  });

  it("another organisation's document is never shown (always runs)", async () => {
    const theirs = await make(
      "bill",
      { counterpartyName: "Other Org Only Ltd" },
      OTHER,
    );
    expect((await refusal("get_bill", { id: theirs.id })).code).toBe(
      "not_found",
    );
    expect(
      (await search("search_bills", { query: "Other Org Only" })).total,
    ).toBe(0);
    expect(
      (await search("search_bills", { query: "Other Org Only" }, OTHER)).total,
    ).toBe(1);
  });
});

describe("AA-2 get carries the data the pages, the PDF and the tax mapping read", () => {
  it("an issued invoice keeps the address and tax ID it was issued with, a draft previews the contact's", async () => {
    const [c] = await asOwner(() =>
      db
        .insert(contacts)
        .values({
          orgId: ORG,
          displayName: "Hans Müller GmbH",
          email: "hans@example.test",
          countryCode: "de",
          addressLine1: "Hauptstrasse 1",
          city: "Berlin",
          postalCode: "10115",
        })
        .returning(),
    );
    await asOwner(() =>
      db.insert(contactIdentifiers).values({
        orgId: ORG,
        contactId: c.id,
        scheme: "vat",
        value: "DE123456789",
        countryCode: "DE",
      }),
    );
    const made = await make("invoice", { contactId: c.id });
    const draft = await get("invoice", made.id);
    expect(draft.counterpartyDetails).toBeNull();
    expect(draft.contactEmail).toBe("hans@example.test");
    expect(draft.contactPreview).toEqual({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
      counterpartyDetails: {
        addressLine1: "Hauptstrasse 1",
        city: "Berlin",
        postalCode: "10115",
      },
    });
    await ok("issue_invoice", { id: made.id });
    await asOwner(() =>
      db
        .update(contacts)
        .set({ city: "Munich", email: "new@example.test" })
        .where(eq(contacts.id, c.id)),
    );
    const issued = await get("invoice", made.id);
    expect(issued).toMatchObject({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "DE",
      counterpartyDetails: {
        addressLine1: "Hauptstrasse 1",
        city: "Berlin",
        postalCode: "10115",
      },
      contactPreview: null,
    });
    // A bill with only a supplier name has no contact to preview.
    expect((await get("bill", (await make("bill")).id)).contactPreview).toBe(
      null,
    );
  });

  it("each link names the other document, and the credited sum is shown", async () => {
    const inv = await make("invoice");
    await ok("issue_invoice", { id: inv.id });
    const note = await make("credit_note");
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: note.id,
        toDocumentId: inv.id,
        amount: "30.00",
      }),
    );
    // A draft credit is listed too, with its own status, and credits nothing yet.
    const draftNote = await make("credit_note");
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: draftNote.id,
        toDocumentId: inv.id,
        amount: "10.00",
      }),
    );
    await ok("issue_credit_note", { id: note.id });
    const noteNo = (await get("credit_note", note.id)).number;
    const asInvoice = await get("invoice", inv.id);
    // 100.00 + 24% VAT = 124.00 on the invoice, 30.00 credited.
    expect(asInvoice.credited).toBe("30.00");
    expect(asInvoice.links).toHaveLength(2);
    expect(asInvoice.links).toContainEqual({
      type: "credits",
      direction: "to",
      documentId: note.id,
      kind: "credit_note",
      number: noteNo,
      amount: "30.00",
      status: "issued",
      issueDate: "2026-03-10",
      taxInclusiveTotal: "124.00",
      payableTotal: "124.00",
      currencyCode: "EUR",
      deletedAt: null,
    });
    expect(asInvoice.links).toContainEqual(
      expect.objectContaining({
        documentId: draftNote.id,
        status: "draft",
        number: null,
        amount: "10.00",
      }),
    );
    const asNote = await get("credit_note", note.id);
    expect(asNote.credited).toBe("0.00");
    expect(asNote.links[0]).toMatchObject({
      direction: "from",
      kind: "invoice",
      status: "issued",
      payableTotal: "124.00",
      currencyCode: "EUR",
    });
    // Always runs: the other organisation's link table shows nothing of this.
    expect(
      (await get("bill", (await make("bill", {}, OTHER)).id, OTHER)).links,
    ).toEqual([]);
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

describe("AA-6 more of what is stored can be sent back", () => {
  it("stored notes over 4,000 characters go back unchanged, one over the cap is refused", async () => {
    const long = "n".repeat(5000);
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "bill",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier",
        notes: long,
        content: { mode: "computed", lines: [{ ...line, taxes: [] }] },
      }),
    );
    const got = await get("bill", made.id);
    expect(got.notes).toHaveLength(5000);
    const back = await ok("update_bill", {
      id: made.id,
      notes: got.notes,
      terms: "t",
    });
    expect((back as Detail).notes).toBe(long);
    const longer = await refusal("update_bill", {
      id: made.id,
      notes: "n".repeat(50_001),
    });
    expect(longer).toMatchObject({
      code: "invalid_input",
      issues: [{ path: "notes", message: "text_invalid" }],
    });
    expect((await get("bill", made.id)).notes).toBe(long);
  });

  it("outer spaces in a line's description stay", async () => {
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "bill",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        counterpartyName: "Supplier",
        content: {
          mode: "computed" as const,
          lines: [{ ...line, taxes: [], description: "  Rent, March  " }],
        },
      }),
    );
    const got = await get("bill", made.id);
    expect(got.lines[0].description).toBe("  Rent, March  ");
    await ok("update_bill", { id: made.id, lines: got.lines });
    expect((await get("bill", made.id)).lines[0].description).toBe(
      "  Rent, March  ",
    );
  });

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

  it("the supplier's number is editable on a bill, a sale number is not", async () => {
    const bill = await make("bill", { number: "SUP-1" });
    const changed = await ok("update_bill", { id: bill.id, number: "SUP-2/A" });
    expect(changed.number).toBe("SUP-2/A");
    const echoed = await get("bill", bill.id);
    await ok("update_bill", { id: bill.id, number: echoed.number });
    expect((await get("bill", bill.id)).number).toBe("SUP-2/A");
    // A stored number the create format would refuse still goes back.
    await asOwner(() =>
      db
        .update(documents)
        .set({ number: "ΤΙΜ (12)" })
        .where(eq(documents.id, bill.id)),
    );
    await ok("update_bill", { id: bill.id, number: "ΤΙΜ (12)", notes: "x" });
    const sale = await make("invoice");
    expect(
      (await refusal("update_invoice", { id: sale.id, number: "A-1" })).code,
    ).toBe("invalid_input");
  });
});

describe("AA-5 the document sent back as get returned it is the same document", () => {
  const sendBack = async (kind: Kind, id: string) => {
    const got = await get(kind, id);
    const keys = Object.keys(updateDocumentSchema(kind).shape);
    const body = Object.fromEntries(
      keys.filter((k) => k in got).map((k) => [k, got[k]]),
    );
    const again = await ok(`update_${kind}`, { ...body, id });
    const bare = ({ updatedAt: _u, version: _v, lines, ...r }: Detail) => ({
      ...r,
      lines: lines.map(({ id: _id, ...l }: Detail) => l),
    });
    return [bare(got as Detail), bare(await get(kind, id)), again] as const;
  };
  it.each(KINDS)(
    "%s, computed: the document is the same before and after",
    async (kind) => {
      const made = await make(kind, {
        notes: "n",
        lines: [line, exempt, { ...line, name: "Third", description: " d " }],
      });
      const [before, after] = await sendBack(kind, made.id);
      expect(after).toEqual(before);
    },
  );
  it.each(["bill", "supplier_credit", "invoice"] as const)(
    "%s, recorded: stated amounts, stamp duty and all",
    async (kind) => {
      const vat = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
      const made = await asOwner(() =>
        createDocument(db, {
          orgId: ORG,
          kind,
          origin: "import",
          issueDate: "2026-03-10",
          currencyCode: "EUR",
          ...(kind === "invoice"
            ? { contactId: contactA }
            : { counterpartyName: "Supplier" }),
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
              {
                name: "Fee",
                quantity: "2",
                unitPrice: "5",
                netAmount: "10.00",
                taxes: [
                  {
                    taxType: "stamp_duty",
                    categoryCode: null,
                    rate: null,
                    baseAmount: "10.00",
                    amount: "0.50",
                  },
                ],
              },
            ],
          },
        } as never),
      );
      const [before, after] = await sendBack(kind, made.id);
      expect(after).toEqual(before);
      expect((after as Detail).amountsMode).toBe("recorded");
    },
  );
});

describe("AA-8 what get shows in order, with names and every tax", () => {
  const vat = { taxType: "vat" as const, categoryCode: "S", rate: "24" };
  it("lines come in their order, and a changed order stays", async () => {
    const names = ["C", "A", "B", "D"];
    const made = await make("invoice", {
      lines: names.map((name) => ({ ...line, name })),
    });
    const lineNames = async (id: string) =>
      (await get("invoice", id)).lines.map((l: { name: string }) => l.name);
    expect(await lineNames(made.id)).toEqual(names);
    const got = await get("invoice", made.id);
    await ok("update_invoice", {
      id: made.id,
      lines: [...got.lines].reverse(),
    });
    expect(await lineNames(made.id)).toEqual([...names].reverse());
  });

  it("a bill names its category, and clearing it shows none", async () => {
    const [cat] = await asOwner(async () => {
      await db
        .insert(expenseGroups)
        .values({ code: "operating", nameEn: "Operating" })
        .onConflictDoNothing();
      return db
        .insert(expenseCategories)
        .values({
          orgId: ORG,
          groupCode: "operating",
          code: "aa8-rent",
          name: "Office rent",
        })
        .returning();
    });
    const bill = await make("bill", { categoryId: cat.id });
    expect(await get("bill", bill.id)).toMatchObject({
      categoryId: cat.id,
      categoryName: "Office rent",
    });
    await ok("update_bill", { id: bill.id, categoryId: null });
    expect(await get("bill", bill.id)).toMatchObject({
      categoryId: null,
      categoryName: null,
    });
  });

  it("a recorded tax without its amount is refused, not stored as zero", async () => {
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
              netAmount: "100.00",
              taxes: [{ ...vat, baseAmount: "100.00", amount: "24.00" }],
            },
          ],
        },
      }),
    );
    const got = await get("bill", made.id);
    const lines = got.lines.map((l: Detail) => ({
      ...l,
      taxes: l.taxes.map(({ amount: _a, ...t }: Detail) => t),
    }));
    expect(await refusal("update_bill", { id: made.id, lines })).toMatchObject({
      code: "invalid_state",
    });
    expect((await get("bill", made.id)).totals.payableTotal).toBe("124.00");
  });

  it("two stamp duties of different categories stay two after a round trip", async () => {
    const made = await asOwner(() =>
      createDocument(db, {
        orgId: ORG,
        kind: "invoice",
        origin: "import",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        contactId: contactA,
        content: {
          mode: "computed" as const,
          lines: [
            { name: "Work", quantity: "1", unitPrice: "100", taxes: [vat] },
          ],
          documentTaxes: [
            { taxType: "stamp_duty", categoryCode: null, amount: "1.50" },
            { taxType: "stamp_duty", categoryCode: "B", amount: "2.00" },
          ],
        },
      }),
    );
    // 100.00 + VAT 24.00 + stamp duty 1.50 + 2.00.
    const before = await get("invoice", made.id);
    expect(before.totals.payableTotal).toBe("127.50");
    const amounts = (d: Detail) =>
      d.taxBreakdown
        .filter((t: Detail) => t.taxType === "stamp_duty")
        .map((t: Detail) => [t.categoryCode, t.amount]);
    expect(amounts(before)).toEqual([
      ["B", "2.00"],
      [null, "1.50"],
    ]);
    await ok("update_invoice", { id: made.id, lines: before.lines });
    const after = await get("invoice", made.id);
    expect(after.totals).toEqual(before.totals);
    expect(amounts(after)).toEqual(amounts(before));
  });
});

describe("AB-1 the contact's e-mail is always shown, a booked bill previews its contact", () => {
  it("shows the live e-mail on an issued invoice, and a bill's stated values win over the contact's", async () => {
    const [c] = await asOwner(() =>
      db
        .insert(contacts)
        .values({
          orgId: ORG,
          displayName: "Supplier Contact",
          email: "old@example.test",
          countryCode: "fr",
          city: "Lyon",
        })
        .returning(),
    );
    const inv = await make("invoice", { contactId: c.id });
    await ok("issue_invoice", { id: inv.id });
    await asOwner(() =>
      db
        .update(contacts)
        .set({ email: "new@example.test" })
        .where(eq(contacts.id, c.id)),
    );
    expect((await get("invoice", inv.id)).contactEmail).toBe(
      "new@example.test",
    );
    const bill = await make("bill", {
      contactId: c.id,
      counterpartyName: undefined,
      counterpartyTaxId: "STATED-1",
    });
    await asOwner(() =>
      db
        .update(contacts)
        .set({ countryCode: "it" })
        .where(eq(contacts.id, c.id)),
    );
    const got = await get("bill", bill.id);
    expect(got.status).toBe("booked");
    expect(got.contactPreview).toMatchObject({
      counterpartyTaxId: "STATED1",
      // Read in the contact's country when it was saved: the number keeps it when the contact moves.
      counterpartyCountry: "FR",
      counterpartyDetails: { city: "Lyon" },
    });
    // Always runs: the other organisation sees none of it.
    expect((await refusal("get_bill", { id: bill.id }, OTHER)).code).toBe(
      "not_found",
    );
  });
});

describe("AB-3 outer spaces survive on both ways", () => {
  it("keeps spaces in names, number, tax ID, notes and terms, and a blank description as sent", async () => {
    const made = await make("bill", {
      counterpartyName: " Supplier Ltd ",
      counterpartyTaxId: " n/a ?! ",
      notes: " n ",
      terms: " t ",
      lines: [{ ...line, taxes: [], description: "   " }],
    });
    const got = await get("bill", made.id);
    expect(got).toMatchObject({
      counterpartyName: " Supplier Ltd ",
      counterpartyTaxId: " n/a ?! ",
      notes: " n ",
      terms: " t ",
    });
    expect(got.lines[0].description).toBe("   ");
    await ok("update_bill", {
      id: made.id,
      number: " SUP-9 ",
      lines: got.lines,
    });
    const back = await get("bill", made.id);
    expect(back).toMatchObject({
      number: " SUP-9 ",
      counterpartyName: " Supplier Ltd ",
    });
    expect(back.lines[0].description).toBe("   ");
    await ok("update_bill", {
      id: made.id,
      lines: [{ ...line, taxes: [], description: "" }],
    });
    expect((await get("bill", made.id)).lines[0].description).toBeNull();
    // Always runs: the other organisation sees none of it.
    expect((await refusal("get_bill", { id: made.id }, OTHER)).code).toBe(
      "not_found",
    );
  });
});

describe("DA-4 what get returns goes back unchanged", () => {
  it("a tax ID that looks like another country's prefix keeps its stored form when sent back", async () => {
    const made = await make("bill", {
      counterpartyTaxId: "FRDE123456789",
      counterpartyCountry: "FR",
    });
    const got = await get("bill", made.id);
    expect(got).toMatchObject({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "FR",
    });
    await ok("update_bill", {
      id: made.id,
      counterpartyTaxId: got.counterpartyTaxId,
      counterpartyCountry: got.counterpartyCountry,
    });
    expect(await get("bill", made.id)).toMatchObject({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "FR",
    });
    // The tax ID alone, as a form may send it: the stored country stays too.
    await ok("update_bill", {
      id: made.id,
      counterpartyTaxId: got.counterpartyTaxId,
    });
    expect(await get("bill", made.id)).toMatchObject({
      counterpartyTaxId: "DE123456789",
      counterpartyCountry: "FR",
    });
  });
});

describe("get passes our own refusal code on and keeps authority wording inside", () => {
  const seedFailedSubmission = (invoiceId: string, errorMessage: string) =>
    asOwner(() =>
      db.insert(countryIntegrationSubmissions).values({
        orgId: ORG,
        countryCode: "GR",
        kind: "mydata",
        status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.FAILED,
        errorMessage,
        documentId: invoiceId,
      }),
    );

  it("a failed send stored with our own refusal code returns it as refusal", async () => {
    const made = await make("invoice");
    await seedFailedSubmission(made.id, "vat:exemption_required:2");
    const got = await get("invoice", made.id);
    expect(got.submissions[0].refusal).toBe("vat:exemption_required:2");
  });

  it("a failed send stored with authority wording returns no refusal and hides the text", async () => {
    const made = await make("invoice");
    await seedFailedSubmission(made.id, "Invalid tax ID of Example Ltd");
    const got = await get("invoice", made.id);
    expect(got.submissions[0].refusal).toBeNull();
    expect(JSON.stringify(got)).not.toContain("Invalid tax ID of Example Ltd");
  });
});
