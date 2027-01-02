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
  columnRate: (r: number) => r.toFixed(8),
  isCurrencySupported: (c: string) => ["EUR", "USD"].includes(c),
  getFxRate: vi.fn(async () => ({
    kind: "Hit",
    value: { rate: { toFixed: () => "0.92000000" } },
  })),
}));

import { eq } from "drizzle-orm";
import { inOrg } from "@/lib/tenancy";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { z } from "zod";
import {
  contactIdentifiers,
  contacts,
  countryIntegrationCredentials,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  documents,
  expenseCategories,
  organisations,
  products,
  proposals,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import {
  createExecutor,
  createProposals,
  defineRegistry,
  viewOf,
  propose,
} from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { lockExistingDocuments } from "@/lib/books";
import { asApp } from "../books/writer-fixtures";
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
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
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
      "lines.0.taxes": "VAT 24% base 50.00 tax 12.00",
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
    expect(d[`credits.${inv.number} 2026-03-10 124.00.openBalance`]).toEqual({
      before: "124.00",
      after: "114.00",
    });
  });
});

describe("update, void and payments show the stored result", () => {
  it("update_bill: only the changed figures; sending the stored values back changes nothing", async () => {
    const notes = "Grüße\nΆΈΉ ΟΙΚΙΑ ΣΕ ΚΕΦΑΛΑΙΑ";
    const b = await ok("create_bill", bill({ notes }));
    expect(visible(await shown("update_bill", { id: b.id, notes }))).toEqual(
      [],
    );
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
    // The paid document and its share are shown as context, not as a change.
    expect(d["documents.0"]).toEqual({
      before: "bill no number 62.00",
      after: "bill no number 62.00",
    });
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

  it("lines show one by one up to 50; past that only the count, and no proposal is taken", async () => {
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
    // A card that hides a line cannot be approved (proposals/service.ts).
    expect(
      await propose(
        ctxFor(db, {
          channel: "agent",
          actor: { kind: "agent", threadId: null },
        }),
        "create_bill",
        bill({ lines: many }),
      ),
    ).toMatchObject({ status: "failed", error: { code: "invalid_input" } });
  });
});

describe("the preview reads under the row lock", () => {
  it("locks the documents in id order, leaving out a missing or foreign one", async () => {
    const lock = (orgId: string, ids: string[]) =>
      asApp(db as never, orgId, (tx) => lockExistingDocuments(tx, orgId, ids));
    const missing = "33333333-3333-4333-8333-333333333333";
    const a = (await ok("create_bill", bill())).id as string;
    const b = (await ok("create_bill", bill())).id as string;
    const ids = [a, b].sort();
    const rows = await lock(ORG, [ids[1], ids[0], ids[0], missing]);
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(await lock(OTHER, ids)).toEqual([]);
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
  fileId:
    "attaches a file the organisation already holds; no figure or party changes",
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

// ---------------------------------------------------------------------------
// Review round of the previews: what the person sees is all that they rely on.

const PURCHASE = ["bill", "supplier_credit"];
const registry = defineRegistry(documentArea.entities, caps as never);
const proposing = () => createProposals(registry);
/** The fields a person sees as a change: not hidden, and different. */
const visible = (d: Diff) =>
  Object.entries(d).filter(
    ([k, v]) => !k.startsWith("_") && v.before !== v.after,
  );
const draftInput = (kind: string): Record<string, unknown> =>
  PURCHASE.includes(kind)
    ? bill()
    : {
        ...sale(),
        ...(kind === "credit_note" ? { reason: "return" } : {}),
        ...(kind === "quote" ? { validUntil: "2026-04-01" } : {}),
      };
async function docIn(kind: string, state: string): Promise<string> {
  const make = async (n: string) =>
    (await ok(`${n}_${kind}`, draftInput(kind))).id as string;
  if (state === "issued") return make("create_issued");
  const id = await make("create");
  if (state === "deleted") await ok(`delete_${kind}`, { id });
  if (state === "sent" || state === "accepted")
    await ok(`send_${kind}`, { id });
  if (state === "accepted") await ok(`accept_${kind}`, { id });
  return id;
}
const openState = (k: string) => (PURCHASE.includes(k) ? "booked" : "issued");
const NEEDS: Record<string, (kind: string) => string> = {
  update: (k) => (PURCHASE.includes(k) ? "booked" : "draft"),
  delete: () => "draft",
  restore: () => "deleted",
  issue: () => "draft",
  send: () => "draft",
  void: openState,
  record_payment: openState,
  convert: (k) => (k === "quote" ? "accepted" : "issued"),
  accept: () => "sent",
  reject: () => "sent",
};
const bookedState = (k: string) => (PURCHASE.includes(k) ? "booked" : "draft");

describe("every write of every kind shows a change a person can see", () => {
  const names = caps.filter((k) => k.effect === "write").map((k) => k.name);
  it.each(names)("%s", async (name) => {
    let input: Record<string, unknown>;
    if (name === "void_payment") {
      const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
      input = {
        id: (await ok("get_bill", { id: b.id })).payments[0].paymentId,
      };
    } else {
      const kind = KINDS.find((k) => name.endsWith(`_${k}`))!;
      if (name.startsWith("create_")) input = draftInput(kind);
      else {
        const action = name.slice(0, -kind.length - 1);
        const id = await docIn(kind, (NEEDS[action] ?? bookedState)(kind));
        input =
          action === "update"
            ? { id, notes: "x" }
            : action === "record_payment"
              ? { id, paidOn: "2026-03-20", amount: "10.00" }
              : { id };
      }
    }
    const { r, diff } = await preview(name, input);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(visible(diff)).not.toEqual([]);
  });

  it("send of an issued invoice shows that it is queued and was not sent before; deleted and restored show yes and no", async () => {
    const id = await docIn("invoice", "issued");
    const d = await shown("send_invoice", { id });
    expect(d.queued).toEqual({ before: false, after: true });
    expect(d.sentBefore).toEqual({ before: false, after: false });
    const draft = await docIn("invoice", "draft");
    expect((await shown("delete_invoice", { id: draft })).deleted).toEqual({
      before: null,
      after: true,
    });
    await ok("delete_invoice", { id: draft });
    expect((await shown("restore_invoice", { id: draft })).deleted).toEqual({
      before: true,
      after: null,
    });
  });
});

const renameClient = (name: string) =>
  asOwner(() =>
    db
      .update(contacts)
      .set({ displayName: name })
      .where(eq(contacts.id, c.client)),
  );
const snapshot = (kind: string, id: string) => ok(`get_${kind}`, { id });

/** Approved, changed in between, run: `conflict`, and nothing written by the run. */
async function expectLostRun(
  name: string,
  input: object,
  change: () => Promise<unknown>,
  kind: string,
  id: string,
) {
  const ctx = await approvedFor(name, input);
  await change();
  const was = await snapshot(kind, id);
  const lost = await execute(name, input, ctx);
  expect(!lost.ok && lost.error.code).toBe("conflict");
  expect(await snapshot(kind, id)).toEqual(was);
}
const worth = (price: string) => [vatLine(price, "Work")];

describe("an approval covers everything the person relied on", () => {
  afterEach(() => renameClient("Client A"));
  it("issue_proforma: 124.00 became 12,400.00 in between", async () => {
    const id = await docIn("proforma", "draft");
    await expectLostRun(
      "issue_proforma",
      { id },
      () => ok("update_proforma", { id, lines: worth("10000") }),
      "proforma",
      id,
    );
  });
  it("issue_credit_note: 10.00 became 9,000.00 in between", async () => {
    const made = await ok("create_credit_note", {
      ...sale({
        lines: [{ name: "Credit", quantity: "1", unitPrice: "10", taxes: [] }],
      }),
      reason: "return",
    });
    const lines = [
      { name: "Credit", quantity: "1", unitPrice: "9000", taxes: [] },
    ];
    await expectLostRun(
      "issue_credit_note",
      { id: made.id },
      () => ok("update_credit_note", { id: made.id, lines }),
      "credit_note",
      made.id,
    );
  });
  it("issue_invoice: only the terms changed in between", async () => {
    const id = await docIn("invoice", "draft");
    await expectLostRun(
      "issue_invoice",
      { id },
      () => ok("update_invoice", { id, terms: "Net 60" }),
      "invoice",
      id,
    );
  });
  it("send_invoice and delete_invoice: the total changed in between", async () => {
    for (const name of ["send_invoice", "delete_invoice"]) {
      const id = await docIn("invoice", "draft");
      await expectLostRun(
        name,
        { id },
        () => ok("update_invoice", { id, lines: worth("10000") }),
        "invoice",
        id,
      );
    }
  });
  it("void_invoice and restore_invoice: the client was renamed in between", async () => {
    const issued = await docIn("invoice", "issued");
    await expectLostRun(
      "void_invoice",
      { id: issued },
      () => renameClient("Client B"),
      "invoice",
      issued,
    );
    await renameClient("Client A");
    const gone = await docIn("invoice", "deleted");
    await expectLostRun(
      "restore_invoice",
      { id: gone },
      () => renameClient("Client B"),
      "invoice",
      gone,
    );
  });
  it("record_payment_bill: the supplier and its number changed in between", async () => {
    const id = await docIn("bill", "booked");
    const input = { id, paidOn: "2026-03-20", amount: "10.00" };
    await expectLostRun(
      "record_payment_bill",
      input,
      () =>
        ok("update_bill", {
          id,
          number: "SUP-99",
          counterpartyName: "Other SA",
        }),
      "bill",
      id,
    );
  });
  it("void_payment: the number of the paid bill changed in between", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const paymentId = (await ok("get_bill", { id: b.id })).payments[0]
      .paymentId;
    await expectLostRun(
      "void_payment",
      { id: paymentId },
      () => ok("update_bill", { id: b.id, number: "SUP-98" }),
      "bill",
      b.id,
    );
  });
  it("record_payment_bill and void_payment: only the terms of the bill changed in between", async () => {
    const id = await docIn("bill", "booked");
    await expectLostRun(
      "record_payment_bill",
      { id, paidOn: "2026-03-20", amount: "10.00" },
      () => ok("update_bill", { id, terms: "Net 60" }),
      "bill",
      id,
    );
    const paid = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const paymentId = (await ok("get_bill", { id: paid.id })).payments[0]
      .paymentId;
    await expectLostRun(
      "void_payment",
      { id: paymentId },
      () => ok("update_bill", { id: paid.id, terms: "Net 60" }),
      "bill",
      paid.id,
    );
  });
  it("create_issued_invoice: the client was renamed in between; nothing is created", async () => {
    const input = sale();
    const ctx = await approvedFor("create_issued_invoice", input);
    await renameClient("Client B");
    const n = await countDocs();
    const lost = await execute("create_issued_invoice", input, ctx);
    expect(!lost.ok && lost.error.code).toBe("conflict");
    expect(await countDocs()).toBe(n);
  });
  it("two pending create_issued_invoice proposals are both approved; the numbers follow each other", async () => {
    const input = sale();
    const first = await approvedFor("create_issued_invoice", input);
    const second = await approvedFor("create_issued_invoice", input);
    const a = await execute("create_issued_invoice", input, first);
    const b = await execute("create_issued_invoice", input, second);
    expect([a.ok, b.ok]).toEqual([true, true]);
    const num = (r: unknown) =>
      Number((r as { data: Out }).data.number.match(/(\d+)$/)[1]);
    expect(num(b)).toBe(num(a) + 1);
  });
});

describe("a number handed out at the run is never compared", () => {
  it("an own number shows as next; a supplier's number and an existing number stay", async () => {
    expect((await shown("create_issued_invoice", sale())).number.after).toBe(
      "next",
    );
    const draft = await docIn("invoice", "draft");
    expect((await shown("send_invoice", { id: draft })).number.after).toBe(
      "next",
    );
    const b = await docIn("bill", "booked");
    expect(
      (await shown("update_bill", { id: b, number: "SUP-7" })).number.after,
    ).toBe("SUP-7");
    const issued = await ok("create_issued_invoice", sale());
    expect((await shown("void_invoice", { id: issued.id })).number).toEqual({
      before: issued.number,
      after: issued.number,
    });
  });
});

describe("the preview names each nested line and tax field", () => {
  const base = vatLine("100", "Work");
  const exempt = {
    ...base,
    taxes: [
      {
        taxType: "vat",
        categoryCode: "E",
        rate: "0",
        exemptionReasonCode: "VATEX-EU-132-1C",
        exemptionReasonText: "R-A",
      },
    ],
  };
  type LRow = [
    state: string,
    field: string,
    value: unknown,
    key: string,
    tax?: true,
  ];
  const LINE_ROWS: LRow[] = [
    ["plain", "name", "Other", "lines.0.name"],
    ["plain", "description", "Note", "lines.0.description"],
    ["plain", "productId", "$p", "lines.0.product"],
    ["plain", "unitCode", "HUR", "lines.0.unit"],
    ["plain", "quantity", "2", "lines.0.quantity"],
    ["plain", "unitPrice", "90", "lines.0.unitPrice"],
    ["plain", "taxType", "other", "lines.0.taxes", true],
    ["plain", "categoryCode", "L", "lines.0.taxes", true],
    ["plain", "rate", "13", "lines.0.taxes", true],
    ["exempt", "exemptionReasonCode", "VATEX-EU-132-1B", "lines.0.taxes", true],
    ["exempt", "exemptionReasonText", "R-B", "lines.0.taxes", true],
    ["recorded", "netAmount", "50.50", "lines.0.netAmount"],
    ["recorded", "amount", "12.50", "lines.0.taxes", true],
    ["recorded", "baseAmount", "50.50", "lines.0.taxes", true],
  ];
  const OMITTED_LINE = ["id", "position"];
  it("every nested field of a line or a tax is a row or has a reason", () => {
    const schema = z.toJSONSchema(
      caps.find((k) => k.name === "update_bill")!.input,
      { io: "input" },
    ) as unknown as {
      properties: {
        lines: {
          items: {
            properties: Record<string, { items?: { properties: object } }>;
          };
        };
      };
    };
    const item = schema.properties.lines.items.properties;
    const fields = [
      ...Object.keys(item).filter((f) => f !== "taxes"),
      ...Object.keys(item.taxes.items!.properties),
    ];
    const covered = new Set([...LINE_ROWS.map((r) => r[1]), ...OMITTED_LINE]);
    expect(fields.filter((f) => !covered.has(f))).toEqual([]);
  });
  it.each(LINE_ROWS)(
    "%s line: changing %s shows in %s",
    async (state, field, value, key, tax) => {
      const [product] = await asOwner(() =>
        db
          .insert(products)
          .values({
            orgId: ORG,
            name: "Widget",
            unitPrice: "10.00",
            unitCode: "C62",
            categoryCode: "S",
          })
          .returning(),
      );
      const start =
        state === "recorded"
          ? recordedLine
          : state === "exempt"
            ? exempt
            : base;
      const made = await ok(
        state === "recorded" ? "create_bill" : "create_invoice",
        state === "recorded"
          ? bill({ lines: [recordedLine], amountsMode: "recorded" })
          : sale({ lines: [start] }),
      );
      const v = value === "$p" ? product.id : value;
      const line = tax
        ? { ...start, taxes: [{ ...start.taxes[0], [field]: v }] }
        : { ...start, [field]: v };
      const d = await shown(
        state === "recorded" ? "update_bill" : "update_invoice",
        { id: made.id, lines: [line] },
      );
      expect(d[key], JSON.stringify(Object.keys(d))).toBeDefined();
      expect(d[key].before).not.toEqual(d[key].after);
      if (key === "lines.0.product") expect(d[key].after).toBe("Widget");
    },
  );
  it("a changed text after line 50 says more lines changed; a replaced contact with the same name says so", async () => {
    const many = (last: string) =>
      Array.from({ length: 51 }, (_, i) =>
        vatLine("1", i === 50 ? last : `L${i}`),
      );
    const b = await ok("create_bill", bill({ lines: many("L50") }));
    const d = await shown("update_bill", {
      id: b.id,
      lines: many("L50 changed"),
    });
    expect(d.moreLinesChanged.after).toBe(true);
    const twins = await asOwner(() =>
      db
        .insert(contacts)
        .values([
          { orgId: ORG, displayName: "Twin Co" },
          { orgId: ORG, displayName: "Twin Co" },
        ])
        .returning(),
    );
    const inv = await ok("create_invoice", sale({ contactId: twins[0].id }));
    const swapped = await shown("update_invoice", {
      id: inv.id,
      contactId: twins[1].id,
    });
    expect(swapped.contactReplaced.after).toBe(true);
    expect(visible(swapped).map(([k]) => k)).toEqual(["contactReplaced"]);
  });
});

describe("a replayed create, credited balances, link order", () => {
  it("an attemptId that was used shows only replayed, not a new document", async () => {
    const attemptId = "33333333-3333-4333-8333-333333333333";
    await ok("create_bill", bill({ attemptId }));
    const d = await shown("create_bill", bill({ attemptId }));
    expect(Object.keys(d)).toEqual(["replayed"]);
    expect(d.replayed.after).toBe(true);
  });
  it("an attemptId of an open sale draft shows what the resend writes", async () => {
    const attemptId = "44444444-4444-4444-8444-444444444444";
    await ok("create_invoice", sale({ attemptId }));
    const lines = [
      { name: "Changed", quantity: "1", unitPrice: "200", taxes: [] },
    ];
    const d = await shown("create_invoice", sale({ attemptId, lines }));
    expect(Object.keys(d)).not.toContain("replayed");
    expect(JSON.stringify(d)).toContain("Changed");
  });
  it("a credit note shows each credited invoice's balance before and after, keyed by its number", async () => {
    const one = await ok("create_issued_invoice", sale());
    const two = await ok("create_issued_invoice", sale());
    const d = await shown("create_issued_credit_note", {
      ...sale({
        lines: [{ name: "Credit", quantity: "1", unitPrice: "10", taxes: [] }],
      }),
      reason: "return",
      credits: [
        { documentId: two.id, amount: "5.00" },
        { documentId: one.id, amount: "5.00" },
      ],
    });
    // 124.00 minus the 5.00 credit, for both invoices
    for (const n of [one.number, two.number]) {
      expect(d[`credits.${n} 2026-03-10 124.00.openBalance`]).toEqual({
        before: "124.00",
        after: "119.00",
      });
    }
  });
  it.each([[null], ["DUP-1"]])(
    "a supplier credit over two bills that both have the number %s shows two balances, and moving it shows both",
    async (number) => {
      const open = async () =>
        (await ok("create_bill", bill(number ? { number } : {}))).id as string;
      const ids = [await open(), await open()].sort();
      const credit = (over: object = {}) => ({
        ...bill({ lines: [vatLine("10")] }),
        ...over,
      });
      // Bills of 50.00 + 12.00 VAT = 62.00, less a credit of 5.00 = 57.00
      const key = (nth: string) =>
        `credits.${number ?? "no number"} 2026-03-10 62.00${nth}.openBalance`;
      const both = await shown(
        "create_supplier_credit",
        credit({
          credits: ids.map((documentId) => ({ documentId, amount: "5.00" })),
        }),
      );
      for (const nth of ["", " (2)"])
        expect(both[key(nth)]).toEqual({ before: "62.00", after: "57.00" });

      const made = await ok(
        "create_supplier_credit",
        credit({ credits: [{ documentId: ids[0], amount: "5.00" }] }),
      );
      const { version } = await ok("get_supplier_credit", { id: made.id });
      const moved = await shown("update_supplier_credit", {
        id: made.id,
        version,
        credits: [{ documentId: ids[1], amount: "5.00" }],
      });
      expect(moved[key("")]).toEqual({ before: "57.00", after: "62.00" });
      expect(moved[key(" (2)")]).toEqual({ before: "62.00", after: "57.00" });
    },
  );
  it("the links of a document come ordered by document id", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push((await ok("create_issued_invoice", sale())).id);
    const credit = await ok("create_issued_credit_note", {
      ...sale({
        lines: [{ name: "Credit", quantity: "1", unitPrice: "5", taxes: [] }],
      }),
      reason: "return",
      credits: ids.map((documentId) => ({ documentId, amount: "1.00" })),
    });
    const got = (await ok("get_credit_note", { id: credit.id })).links
      .filter((l: Out) => l.type === "credits")
      .map((l: Out) => l.documentId);
    expect(got).toEqual([...got].sort());
  });
});

describe("what leaves the server shows no hidden field and no id", () => {
  const exits = (d: Diff) => {
    expect(Object.keys(d).filter((k) => k.startsWith("_"))).toEqual([]);
    expect(JSON.stringify(d)).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/,
    );
  };
  it("the card, the edit, the changed card and the stored proposal as the assistant reads it", async () => {
    const id = await docIn("bill", "booked");
    const out = await proposing().propose(agent(), "void_bill", {
      id,
      reason: "a",
    });
    if (out.status !== "pending") throw new Error(JSON.stringify(out));
    exits(out.diff);
    const row = (await asOwner(() => db.select().from(proposals))).find(
      (p) => p.id === out.id,
    )!;
    expect(Object.keys(row.diff as object)).toContain("_version");
    exits(viewOf(row as never).diff as Diff);
    const user = ctxFor(db);
    const edited = await proposing().editProposal(user, {
      id: out.id,
      revision: out.revision,
      input: { id, reason: "b" },
    });
    if (edited.status !== "edited") throw new Error(JSON.stringify(edited));
    exits(edited.diff);
    await ok("update_bill", { id, dueDate: "2026-06-01" });
    const ran = await proposing().runProposal(user, {
      id: out.id,
      revision: edited.revision,
    });
    expect(ran.status).toBe("changed");
    exits((ran as { diff: Diff }).diff);
  });
  it("an update that changes nothing a person can see is refused", async () => {
    const id = await docIn("bill", "booked");
    const out = await proposing().propose(agent(), "update_bill", {
      id,
      notes: null,
    });
    expect(out).toMatchObject({
      status: "failed",
      error: { code: "invalid_input" },
    });
  });
});

describe("the lock order of the preview", () => {
  /** The locking selects of a facts call: their SQL text and parameters. */
  async function locksOf(name: string, input: object) {
    const locks: { sql: string; params: unknown[] }[] = [];
    const wrap = (b: any): any =>
      new Proxy(b, {
        get(t, p) {
          const v = t[p];
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            const r = v.apply(t, a);
            if (p === "for") locks.push(t.toSQL());
            return r && typeof r === "object" && "toSQL" in r ? wrap(r) : r;
          };
        },
      });
    const cap = caps.find((k) => k.name === name)!;
    await inOrg({ orgId: ORG } as never, async (tx) => {
      const spy = new Proxy(tx as any, {
        get: (t, p) =>
          p === "select" ? (...a: unknown[]) => wrap(t.select(...a)) : t[p],
      });
      await cap.facts!({ ...ctxFor(db), db: spy } as never, input);
    });
    return locks;
  }
  it("void_bill locks the active payments by id, then the documents by id, in this organisation", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const [first, second] = await locksOf("void_bill", {
      id: b.id,
      withPayment: true,
    });
    expect(first.sql).toMatch(
      /from "payment"[\s\S]*"org_id" = \$\d+[\s\S]*order by "payment"."id"[\s\S]*for update/,
    );
    expect(first.params).toContain(ORG);
    expect(second.sql).toMatch(
      /from "document"[\s\S]*"org_id" = \$\d+[\s\S]*order by "document"."id"[\s\S]*for update/,
    );
    expect(second.params).toEqual(expect.arrayContaining([ORG, b.id]));
  });
  it("a credit note locks the invoices it credits too", async () => {
    const inv = await ok("create_issued_invoice", sale());
    const credit = await ok("create_credit_note", {
      ...sale({ lines: [vatLine("10")] }),
      reason: "return",
      credits: [{ documentId: inv.id, amount: "5.00" }],
    });
    const locks = await locksOf("issue_credit_note", { id: credit.id });
    expect(locks.at(-1)!.sql).toMatch(/from "document"[\s\S]*for update/);
    expect(locks.at(-1)!.params).toEqual(
      expect.arrayContaining([ORG, inv.id, credit.id]),
    );
  });
  it("void_payment locks the payment, then its documents by id, in this organisation", async () => {
    const b = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const paymentId = (await ok("get_bill", { id: b.id })).payments[0]
      .paymentId;
    const [first, second] = await locksOf("void_payment", { id: paymentId });
    expect(first.sql).toMatch(
      /from "payment"[\s\S]*"org_id" = \$\d+[\s\S]*for update/,
    );
    expect(first.params).toEqual(expect.arrayContaining([ORG, paymentId]));
    expect(second.sql).toMatch(
      /from "document"[\s\S]*"org_id" = \$\d+[\s\S]*order by "document"."id"[\s\S]*for update/,
    );
    expect(second.params).toEqual(expect.arrayContaining([ORG, b.id]));
  });
});

describe("send destination, tax authority notices, hidden-only changes", () => {
  const setCountry = (code: string) =>
    asOwner(() =>
      db
        .update(organisations)
        .set({ countryCode: code })
        .where(eq(organisations.id, ORG)),
    );
  const connect = (isActive: boolean) =>
    asOwner(async () => {
      await db.delete(countryIntegrationCredentials);
      await db.insert(countryIntegrationCredentials).values({
        orgId: ORG,
        countryCode: "GR",
        kind: "mydata",
        configJson: {},
        isActive,
      });
    });
  beforeEach(async () => {
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "on");
    await setCountry("GR");
    await connect(true);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await asOwner(() => db.delete(countryIntegrationCredentials));
  });

  it("send_invoice and send_credit_note show the integration the worker picks, as a code", async () => {
    for (const kind of ["invoice", "credit_note"]) {
      const id = await docIn(kind, "issued");
      const d = await shown(`send_${kind}`, { id });
      expect(d.destination).toEqual({ before: "mydata", after: "mydata" });
    }
  });
  it("no integration, one not connected, or direct submission off, shows none; a quote shows no destination", async () => {
    const id = await docIn("invoice", "issued");
    await setCountry("CH");
    expect((await shown("send_invoice", { id })).destination.after).toBe(
      "none",
    );
    await setCountry("GR");
    await connect(false);
    expect((await shown("send_invoice", { id })).destination.after).toBe(
      "none",
    );
    await connect(true);
    vi.stubEnv("EINVOICING_DIRECT_SUBMISSION", "off");
    expect((await shown("send_invoice", { id })).destination.after).toBe(
      "none",
    );
    const quote = await docIn("quote", "draft");
    expect((await shown("send_quote", { id: quote })).destination).toBe(
      undefined,
    );
  });
  it("the destination changed between approval and run: conflict, nothing queued", async () => {
    const id = await docIn("invoice", "issued");
    await expectLostRun(
      "send_invoice",
      { id },
      () => setCountry("CH"),
      "invoice",
      id,
    );
  });

  it("void_invoice of a sent invoice shows the valid copy; a never sent one shows none", async () => {
    const sent = await docIn("invoice", "issued");
    await asOwner(() =>
      db.insert(countryIntegrationSubmissions).values({
        orgId: ORG,
        documentId: sent,
        countryCode: "GR",
        kind: "mydata",
        status: COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED,
        externalId: "MARK-1",
        attemptCount: 1,
        submittedAt: new Date("2026-03-11T10:00:00Z"),
      }),
    );
    const d = await shown("void_invoice", { id: sent });
    expect(d.notices.after).toContain("valid_at_tax_authority");
    expect(d.notices.before).not.toContain("valid_at_tax_authority");
    const plain = await docIn("invoice", "issued");
    expect(
      String((await shown("void_invoice", { id: plain })).notices.after),
    ).not.toContain("valid_at_tax_authority");
  });

  it("only a field the card never shows changed: the changed answer says the document changed", async () => {
    const run = async (change: object) => {
      const id = await docIn("bill", "booked");
      const out = await proposing().propose(agent(), "void_bill", { id });
      if (out.status !== "pending") throw new Error(JSON.stringify(out));
      await ok("update_bill", { id, ...change });
      return proposing().runProposal(ctxFor(db), {
        id: out.id,
        revision: out.revision,
      });
    };
    expect(await run({ internalNotes: "x" })).toMatchObject({
      status: "changed",
      documentChanged: true,
    });
    const shownChange = await run({ dueDate: "2026-06-01" });
    expect(shownChange.status).toBe("changed");
    expect(shownChange).not.toHaveProperty("documentChanged");
  });
});
