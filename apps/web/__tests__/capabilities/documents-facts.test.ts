/**
 * The change previews (`facts`) of the document writes, as opentab_app with
 * two organisations. A preview is the RESULT read after a dry run: what the
 * document holds once the write has run. Figures are worked out by hand: net
 * 50.00 at 24% is VAT 12.00, payable 62.00; net 100.00 is payable 124.00.
 */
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
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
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
vi.mock("@/lib/business-lookup/orchestrator", () => ({
  lookupCompany: vi.fn(),
}));
vi.mock("@/lib/fx", () => ({
  isCurrencySupported: (c: string) => ["EUR", "USD"].includes(c),
  getFxRate: vi.fn(async () => ({
    kind: "Hit",
    value: { rate: { toFixed: () => "0.92000000" } },
  })),
}));

import { asRole, resetRole, type TestDatabase } from "@opentab/db/test-utils";
import { z } from "zod";
import {
  contactIdentifiers,
  contacts,
  documents,
  expenseCategories,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { lockDocumentSet } from "@/lib/capabilities/areas/documents/facts";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { setSharedDb } from "../helpers/shared-db-mock";
import {
  approvedAfterDryRun,
  ctxFor,
  ORG,
  setupDb,
} from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const SURFACES = ["web", "agent", "mcp"] as const;
const caps = [
  ...KINDS.flatMap((k) => documentKindCapabilities(k, { surfaces: SURFACES })),
  ...paymentCapabilities({ surfaces: SURFACES }),
];
const execute = createExecutor(
  defineRegistry(documentArea.entities, caps as never),
);

let db: Db;
let teardown: () => Promise<void>;
const c: Record<string, string> = {};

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
  const made = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Supplier A", company: "Supplier A" },
      {
        orgId: ORG,
        displayName: "Supplier B",
        company: "Supplier B",
        countryCode: "GR",
      },
      { orgId: ORG, displayName: "Client A" },
      { orgId: OTHER, displayName: "Other client" },
      { orgId: ORG, displayName: "Client VAT", countryCode: "GR" },
    ])
    .returning();
  [c.a, c.b, c.client, c.other, c.vat] = made.map((r) => r.id);
  const [cat] = await db
    .insert(expenseCategories)
    .values({ orgId: ORG, groupCode: "other", code: "office", name: "Office" })
    .returning();
  c.cat = cat.id;
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

type Out = Record<string, any>;
type Diff = Record<string, { before: unknown; after: unknown }>;
const as = (org: string, ctx = ctxFor(db)) => ({
  ...ctx,
  principal: { ...ctx.principal, orgId: org },
});
async function ok(name: string, input: unknown, org = ORG): Promise<Out> {
  const r = await execute(name, input, as(org));
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
/** What the approver would see: the diff of a dry run. */
async function preview(name: string, input: unknown, org = ORG) {
  let diff: Diff | undefined;
  const r = await execute(name, input, as(org), {
    dryRun: true,
    onDiff: (d) => (diff = d as Diff),
  });
  return { r, diff: diff ?? {} };
}
async function shown(name: string, input: unknown): Promise<Diff> {
  const { r, diff } = await preview(name, input);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return diff;
}
const after = (d: Diff) =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.after]));

const vatLine = (price: string, name = "Goods") => ({
  name,
  quantity: "1",
  unitPrice: price,
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
});
/** A line that states its amounts: 50.00 and VAT 12.00. */
const recordedLine = {
  ...vatLine("50"),
  netAmount: "50.00",
  taxes: [
    {
      taxType: "vat",
      categoryCode: "S",
      rate: "24",
      baseAmount: "50.00",
      amount: "12.00",
    },
  ],
};
const bill = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  counterpartyName: "Supplier SA",
  lines: [vatLine("50")],
  ...over,
});
const sale = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId: c.client,
  lines: [vatLine("100", "Work")],
  ...over,
});
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}
const agent = () =>
  ctxFor(db, { channel: "agent", actor: { kind: "agent", threadId: null } });
const countDocs = () =>
  asOwner(async () => (await db.select().from(documents)).length);
/** An approved proposal for the diff a dry run of `input` shows now. */
const approvedFor = (name: string, input: unknown) =>
  asOwner(() =>
    approvedAfterDryRun(execute as never, db, name, agent(), input),
  );

describe("create previews show the result", () => {
  it("create_bill paid at once: party, figures, payment and status come from the stored result", async () => {
    const before = await countDocs();
    const d = await shown(
      "create_bill",
      bill({
        contactId: c.b,
        paidOn: "2026-03-12",
        counterpartyName: undefined,
      }),
    );
    expect(after(d)).toMatchObject({
      kind: "bill",
      contact: "Supplier B",
      country: "GR",
      netTotal: "50.00",
      vatTotal: "12.00",
      payableTotal: "62.00",
      paidTotal: "62.00",
      openBalance: "0.00",
      paymentState: "paid",
      paidOn: "2026-03-12",
      "payments.0": "2026-03-12 62.00 EUR (active)",
      "lines.0.taxes": "VAT 24%",
      "lines.0.netAmount": "50.00",
      lineCount: 1,
    });
    expect(Object.values(d).every((v) => v.before === null)).toBe(true);
    expect(await countDocs()).toBe(before);
  });

  it("create_issued_invoice: the number the run hands out and the status are in the preview", async () => {
    const d = await shown("create_issued_invoice", sale());
    expect(d.status.after).toBe("issued");
    expect(d.number.after).toEqual(expect.any(String));
    expect(after(d)).toMatchObject({
      contact: "Client A",
      payableTotal: "124.00",
      openBalance: "124.00",
    });
    expect(Object.keys(d).join()).not.toMatch(/orgId|Id\b|key/i);
  });

  it("a credit note shows the credited invoice and its open balance after the credit", async () => {
    const inv = await ok("create_issued_invoice", sale());
    const d = await shown("create_issued_credit_note", {
      ...sale({
        lines: [{ name: "Credit", quantity: "1", unitPrice: "10", taxes: [] }],
      }),
      reason: "return",
      credits: [{ documentId: inv.id, amount: "10.00" }],
    });
    expect(d["links.0"].after).toBe(`credits invoice ${inv.number} 10.00`);
    // 124.00 minus the 10.00 credit
    expect(d["links.0.openBalance"].after).toBe("114.00");
  });
});

describe("update, void and payments show the stored result", () => {
  it("update_bill: only the changed figures; sending the stored values back changes nothing", async () => {
    const notes = "Grüße\nΆΈΉ ΟΙΚΙΑ ΣΕ ΚΕΦΑΛΑΙΑ";
    const b = await ok("create_bill", bill({ notes }));
    expect(await shown("update_bill", { id: b.id, notes })).toEqual({});
    const d = await shown("update_bill", {
      id: b.id,
      dueDate: "2026-04-10",
      lines: [vatLine("100")],
    });
    expect(d.dueDate).toEqual({ before: null, after: "2026-04-10" });
    expect(d.payableTotal).toEqual({ before: "62.00", after: "124.00" });
    expect(d.openBalance).toEqual({ before: "62.00", after: "124.00" });
    expect(d.notes).toBeUndefined();
  });

  it("update_bill moving paidOn: the old payment shows as void, the new one as active", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const d = await shown("update_bill", { id: b.id, paidOn: "2026-03-15" });
    expect(d["payments.0"]).toEqual({
      before: "2026-03-12 62.00 EUR (active)",
      after: "2026-03-12 62.00 EUR (void)",
    });
    expect(d["payments.1"]).toEqual({
      before: null,
      after: "2026-03-15 62.00 EUR (active)",
    });
    expect(d.paidOn).toEqual({ before: "2026-03-12", after: "2026-03-15" });
  });

  it("void_bill with its payment shows the payment voided and the amounts taken back", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const d = await shown("void_bill", {
      id: b.id,
      withPayment: true,
      reason: "Duplicate",
    });
    expect(d.status).toEqual({ before: "booked", after: "void" });
    expect(d["payments.0"].after).toBe("2026-03-12 62.00 EUR (void)");
    expect(d.paidTotal).toEqual({ before: "62.00", after: "0.00" });
    expect(d.voidReason.after).toBe("Duplicate");
  });

  it("record_payment_bill shows the payment, who paid and what is left open", async () => {
    const b = await ok("create_bill", bill());
    const d = await shown("record_payment_bill", {
      id: b.id,
      paidOn: "2026-03-20",
      amount: "20.00",
      reference: "R-1",
      notes: "Part",
      contactId: c.b,
    });
    expect(after(d)).toMatchObject({
      paidTotal: "20.00",
      openBalance: "42.00",
      paymentState: "partly_paid",
      "payments.0": "2026-03-20 20.00 EUR R-1 (active)",
      "payment.paidOn": "2026-03-20",
      "payment.amount": "20.00",
      "payment.payer": "Supplier B",
      "payment.notes": "Part",
      "payment.state": "active",
      "payment.direction": "out",
    });
    expect(d.openBalance.before).toBe("62.00");
  });

  it("void_payment shows the payment and, per document, its open balance after", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const paid = await ok("get_bill", { id: b.id });
    expect(paid.payments).toHaveLength(1);
    const paymentId = paid.payments[0].paymentId;
    const d = await shown("void_payment", { id: paymentId });
    expect(d["payment.state"]).toEqual({ before: "active", after: "void" });
    expect(d["documents.0.openBalance"]).toEqual({
      before: "0.00",
      after: "62.00",
    });
    expect(d["documents.0.paidOn"]).toEqual({
      before: "2026-03-12",
      after: null,
    });
    expect(d["documents.0"]).toBeUndefined();
  });

  it("another organisation's document gives no preview and no data", async () => {
    const other = await ok(
      "create_issued_invoice",
      sale({ contactId: c.other }),
      OTHER,
    );
    const { r, diff } = await preview("update_invoice", {
      id: other.id,
      notes: "x",
    });
    expect(r.ok).toBe(false);
    expect(diff).toEqual({});
    expect(JSON.stringify(r)).not.toContain("Other client");
  });
});

describe("the party and the lines", () => {
  it("a draft sale shows the tax ID and country its issue would freeze; an issued one its own", async () => {
    await asOwner(() =>
      db.insert(contactIdentifiers).values({
        orgId: ORG,
        contactId: c.vat,
        scheme: "vat",
        value: "123456789",
        countryCode: "GR",
      }),
    );
    const d = await shown("create_invoice", sale({ contactId: c.vat }));
    expect(d.country.after).toBe("GR");
    expect(d.taxId.after).toMatch(/123456789$/);
    const issued = await shown(
      "create_issued_invoice",
      sale({ contactId: c.vat }),
    );
    expect([issued.country.after, issued.taxId.after]).toEqual([
      d.country.after,
      d.taxId.after,
    ]);
    const none = await shown("create_invoice", sale());
    expect(none.taxId).toBeUndefined();
  });

  it("two lines show one by one; after 50 only the count is shown", async () => {
    const two = await shown(
      "create_bill",
      bill({ lines: [vatLine("50", "A"), vatLine("10", "B")] }),
    );
    expect([
      two["lines.0.name"].after,
      two["lines.1.name"].after,
      two.lineCount.after,
    ]).toEqual(["A", "B", 2]);
    const many = Array.from({ length: 51 }, (_, i) => vatLine("1", `L${i}`));
    const d = await shown("create_bill", bill({ lines: many }));
    expect(d.lineCount.after).toBe(51);
    expect(d["lines.49.name"].after).toBe("L49");
    expect(d["lines.50.name"]).toBeUndefined();
  });
});

describe("the preview reads under the row lock", () => {
  it("locks the documents in id order, and only this organisation's", async () => {
    const seen: string[] = [];
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      orderBy: () => chain,
      for: (mode: string) => {
        seen.push(mode);
        return Promise.resolve([]);
      },
    };
    await lockDocumentSet(chain as never, ORG, [c.a, c.a, c.b]);
    expect(seen).toEqual(["update"]);
    await lockDocumentSet(chain as never, ORG, []);
    expect(seen).toEqual(["update"]);
  });
});

describe("what the approver saw is what runs", () => {
  it("a change to a shown field in between rolls the run back; an unchanged record runs", async () => {
    const b = await ok("create_bill", bill());
    const input = { id: b.id, dueDate: "2026-04-10" };
    const ctx = await approvedFor("update_bill", input);
    await ok("update_bill", { id: b.id, dueDate: "2026-05-01" });
    const lost = await execute("update_bill", input, ctx);
    expect(lost.ok).toBe(false);
    expect(!lost.ok && lost.error.code).toBe("conflict");
    expect((await ok("get_bill", { id: b.id })).dueDate).toBe("2026-05-01");
    const again = await approvedFor("update_bill", input);
    expect((await execute("update_bill", input, again)).ok).toBe(true);
  });

  it("void_bill: a payment moved after the preview gives a new preview, not a silent void", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const input = { id: b.id, withPayment: true };
    const ctx = await approvedFor("void_bill", input);
    await ok("update_bill", { id: b.id, paidOn: "2026-03-15" });
    const lost = await execute("void_bill", input, ctx);
    expect(!lost.ok && lost.error.code).toBe("conflict");
    expect((await ok("get_bill", { id: b.id })).status).toBe("booked");
  });
});

/**
 * Every input field of every document write changes the diff, or is listed
 * with its reason. Each row: write, the document it runs on, field, a value
 * that differs from the stored one, and the key of the preview that shows it.
 */
type Row = [
  name: string,
  on: string,
  field: string,
  value: unknown,
  key: string,
];
const ROWS: Row[] = [
  ["update_bill", "bill", "contactId", "$b", "contact"],
  ["update_bill", "bill", "counterpartyName", "Other SA", "counterpartyName"],
  ["update_bill", "bill", "counterpartyTaxId", "EL123456789", "taxId"],
  ["update_bill", "bill", "counterpartyCountry", "DE", "country"],
  ["update_bill", "bill", "number", "SUP-7", "number"],
  ["update_bill", "bill", "issueDate", "2026-03-11", "issueDate"],
  ["update_bill", "bill", "dueDate", "2026-04-01", "dueDate"],
  ["update_bill", "bill", "categoryId", "$cat", "category"],
  ["update_bill", "bill", "currencyCode", "USD", "currency"],
  ["update_bill", "usd", "exchangeRate", "0.5", "exchangeRate"],
  ["update_bill", "bill", "pricesIncludeTax", true, "pricesIncludeTax"],
  ["update_bill", "bill", "notes", "Printed", "notes"],
  ["update_bill", "bill", "terms", "Net 30", "terms"],
  ["update_bill", "bill", "internalNotes", "Inside", "internalNotes"],
  ["update_bill", "bill", "paidOn", "2026-03-12", "paidOn"],
  ["update_bill", "bill", "lines", [vatLine("10", "New")], "lines.0.name"],
  ["create_bill", "", "amountsMode", "recorded", "amountsMode"],
  ["update_quote", "quote", "validUntil", "2026-05-01", "validUntil"],
  ["update_credit_note", "credit", "reason", "discount", "reason"],
  ["update_credit_note", "credit", "reasonNote", "Late", "reasonNote"],
  ["update_credit_note", "credit", "credits", "$link", "links.0"],
  ["void_invoice", "issued", "reason", "Wrong client", "voidReason"],
  ["void_bill", "paid", "withPayment", true, "payments.0"],
  ["record_payment_bill", "bill", "paidOn", "2026-03-20", "payment.paidOn"],
  ["record_payment_bill", "bill", "amount", "20.00", "payment.amount"],
  ["record_payment_bill", "usd", "exchangeRate", "0.5", "payment.exchangeRate"],
  ["record_payment_bill", "bill", "contactId", "$b", "payment.payer"],
  ["record_payment_bill", "bill", "reference", "R-9", "payment.reference"],
  ["record_payment_bill", "bill", "notes", "Part", "payment.notes"],
];
const OMITTED: Record<string, string> = {
  id: "selects the record, it is not a change",
  version: "a guard against a newer save; it changes nothing on the record",
  attemptId:
    "only makes a second save of the same form give the first document",
  seriesId:
    "picks the numbering series; a draft has no number and the number shows once issued",
};

describe("every input field changes the preview or says why not", () => {
  const written = caps.filter((k) => k.effect === "write");
  it("every field of every write is a row or has a reason", () => {
    const covered = new Set([
      ...ROWS.map((r) => r[2]),
      ...Object.keys(OMITTED),
    ]);
    const missing = written.flatMap((k) =>
      Object.keys(
        (z.toJSONSchema(k.input, { io: "input" }) as { properties: object })
          .properties,
      )
        .filter((f) => !covered.has(f))
        .map((f) => `${k.name}.${f}`),
    );
    expect(missing).toEqual([]);
    for (const reason of Object.values(OMITTED))
      expect(reason.length).toBeGreaterThan(10);
  });

  it("every write of every kind has facts", () => {
    expect(written.filter((k) => !k.facts).map((k) => k.name)).toEqual([]);
  });

  it.each(ROWS)(
    "%s on a %s: changing %s shows in %s",
    async (name, on, field, value, key) => {
      const docs: Record<string, Out> = {
        bill: await ok(
          "create_bill",
          bill({ contactId: c.a, counterpartyName: undefined }),
        ),
        invoice: await ok("create_invoice", sale()),
        quote: await ok("create_quote", sale({ validUntil: "2026-04-01" })),
        paid: await ok("create_bill", bill({ paidOn: "2026-03-12" })),
        usd: await ok(
          "create_bill",
          bill({ currencyCode: "USD", exchangeRate: "0.9" }),
        ),
        issued: await ok("create_issued_invoice", sale()),
        credit: await ok("create_credit_note", {
          ...sale({
            lines: [
              { name: "Credit", quantity: "1", unitPrice: "10", taxes: [] },
            ],
          }),
          reason: "return",
        }),
      };
      const inv = docs.issued;
      const pick = (v: unknown) =>
        v === "$b"
          ? c.b
          : v === "$cat"
            ? c.cat
            : v === "$link"
              ? [{ documentId: inv.id, amount: "5.00" }]
              : v;
      const input =
        name === "create_bill"
          ? bill({ lines: [recordedLine], [field]: pick(value) })
          : {
              ...(name.startsWith("record_payment")
                ? { paidOn: "2026-03-19", amount: "10.00" }
                : {}),
              id: docs[on].id,
              [field]: pick(value),
            };
      const d = await shown(name, input);
      expect(
        d[key],
        `${key} missing from ${JSON.stringify(Object.keys(d))}`,
      ).toBeDefined();
    },
  );
});
