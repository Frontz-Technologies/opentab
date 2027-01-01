/**
 * The sale capabilities (invoice, credit note, debit note, proforma) as
 * opentab_app with two organisations: money, credits, due dates, one-step
 * create and issue, inputs, roles, history. Every figure is worked out by hand.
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
// The rate service: USD is found, GBP is not.
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  isCurrencySupported: (c: string) => ["EUR", "USD", "GBP"].includes(c),
  getFxRate: vi.fn(async (_d: Date, from: string) =>
    from === "USD"
      ? { kind: "Hit", value: { rate: { toFixed: () => "0.92000000" } } }
      : { kind: "Miss" },
  ),
}));

import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { and, asc, eq } from "drizzle-orm";
import {
  INBOX_ITEM_STATUS,
  activities,
  contactIdentifiers,
  contacts,
  documentLinks,
  documentSeries,
  documents,
  inboxItems,
  jobOutbox,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const caps = [
  ...KINDS.flatMap((k) =>
    documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
  ),
  ...paymentCapabilities({ surfaces: ["web", "agent", "mcp"] }),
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
      { orgId: ORG, displayName: "Client A" },
      { orgId: ORG, displayName: "Client B" },
      { orgId: ORG, displayName: "Net 30", defaultPaymentTerms: 30 },
      { orgId: ORG, displayName: "Net 0", defaultPaymentTerms: 0 },
      { orgId: ORG, displayName: "With VAT", countryCode: "GR" },
      { orgId: OTHER, displayName: "Foreign client" },
    ])
    .returning();
  [c.a, c.b, c.net30, c.net0, c.vat, c.other] = made.map((r) => r.id);
  await db.insert(contactIdentifiers).values({
    orgId: ORG,
    contactId: c.vat,
    scheme: "vat",
    value: "123456789",
    countryCode: "GR",
  });
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}
const run = (name: string, input: unknown, org = ORG, dryRun = false) => {
  const base = ctxFor(db);
  return execute(
    name,
    input,
    { ...base, principal: { ...base.principal, orgId: org } },
    { dryRun },
  );
};
type Out = Record<string, any>;
async function ok(name: string, input: unknown, org = ORG): Promise<Out> {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
async function refusal(name: string, input: unknown, org = ORG) {
  const r = await run(name, input, org);
  expect(r.ok, name).toBe(false);
  return (
    r as {
      error: {
        code: string;
        message: string;
        issues?: { path: string; message: string }[];
      };
    }
  ).error;
}
const why = (e: Awaited<ReturnType<typeof refusal>>) =>
  e.issues?.find((i) => i.path === "reason")?.message;
const remaining = (e: Awaited<ReturnType<typeof refusal>>) =>
  e.issues?.find((i) => i.path === "remaining")?.message;

const vatLine = (price: string) => ({
  name: "Work",
  quantity: "1",
  unitPrice: price,
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
});
const flat = (price: string) => ({
  name: "Credit",
  quantity: "1",
  unitPrice: price,
  taxes: [],
});
const sale = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  contactId: c.a,
  lines: [vatLine("100")],
  ...over,
});
const creditNote = (over: object = {}) => ({
  ...sale({ lines: [flat("10")] }),
  reason: "return",
  ...over,
});
const links = (...ids: (string | [string, string])[]) =>
  ids.map((i) =>
    Array.isArray(i) ? { documentId: i[0], amount: i[1] } : { documentId: i },
  );
/** An issued invoice with one line; 100 at 24% is 124.00, 50 is 62.00. */
const invoice = (net = "100", over: object = {}) =>
  ok("create_issued_invoice", sale({ lines: [vatLine(net)], ...over }));
const issuedCredit = (price: string, credits: unknown, over: object = {}) =>
  run(
    "create_issued_credit_note",
    creditNote({ lines: [flat(price)], credits, ...over }),
  );
const get = (id: string, kind = "invoice") => ok(`get_${kind}`, { id });
const counts = () =>
  asOwner(async () => {
    const n = async (
      t:
        | typeof documents
        | typeof documentLinks
        | typeof jobOutbox
        | typeof activities,
    ) => (await db.select().from(t as never)).length;
    return {
      docs: await n(documents),
      links: await n(documentLinks),
      outbox: await n(jobOutbox),
      acts: await n(activities),
    };
  });
const numbers = () =>
  asOwner(async () =>
    (
      await db
        .select({ number: documents.number })
        .from(documents)
        .where(and(eq(documents.orgId, ORG), eq(documents.kind, "invoice")))
    )
      .map((r) => r.number)
      .filter(Boolean),
  );

describe("money", () => {
  it("T-1 three lines of 10.02 at 24%: VAT 7.21 on the group, rows 2.41, 2.40, 2.40", async () => {
    const made = await ok(
      "create_invoice",
      sale({ lines: [vatLine("10.02"), vatLine("10.02"), vatLine("10.02")] }),
    );
    expect(made.totals).toMatchObject({
      lineNetTotal: "30.06",
      vatTotal: "7.21",
      payableTotal: "37.27",
    });
    expect(made.lines.map((l: Out) => l.taxes[0].amount)).toEqual([
      "2.41",
      "2.40",
      "2.40",
    ]);
  });

  it("T-3 reverse charge keeps 100.00 with no VAT (the reason is asked when the sale is issued)", async () => {
    const ae = {
      name: "Service",
      quantity: "1",
      unitPrice: "100",
      taxes: [
        {
          taxType: "vat",
          categoryCode: "AE",
          rate: "0",
          exemptionReasonCode: "VATEX-EU-AE",
        },
      ],
    };
    const made = await ok("create_invoice", sale({ lines: [ae] }));
    expect(made.totals).toMatchObject({
      vatTotal: "0.00",
      payableTotal: "100.00",
    });
  });

  it("T-4 own currency stores rate 1; a foreign one is looked up; an unknown one is refused", async () => {
    for (const exchangeRate of [undefined, "1", "1.00000000"]) {
      const made = await ok("create_invoice", sale({ exchangeRate }));
      expect(Number(made.exchangeRate)).toBe(1);
    }
    expect(
      (await refusal("create_invoice", sale({ exchangeRate: "0.92" }))).code,
    ).toBe("invalid_input");
    const usd = await ok(
      "create_invoice",
      sale({
        currencyCode: "USD",
        lines: [vatLine("100")].map((l) => ({ ...l, taxes: [] })),
      }),
    );
    expect(Number(usd.exchangeRate)).toBe(0.92);
    expect(usd.totals.payableTotal).toBe("100.00");
    const before = await counts();
    const gbp = await refusal("create_invoice", sale({ currencyCode: "GBP" }));
    expect(why(gbp)).toBe("exchange_rate_required");
    expect(await counts()).toEqual(before);
    // Only the notes change: the stored rate stays and no new lookup is made.
    const { getFxRate } = await import("@/lib/fx");
    const calls = vi.mocked(getFxRate).mock.calls.length;
    const typed = await ok(
      "create_invoice",
      sale({ currencyCode: "USD", exchangeRate: "0.5" }),
    );
    await ok("update_invoice", { id: typed.id, notes: "n" });
    expect(Number((await get(typed.id)).exchangeRate)).toBe(0.5);
    expect(vi.mocked(getFxRate).mock.calls.length).toBe(calls);
  });

  it("a rate looked up before the organisation currency changed is refused", async () => {
    const { getFxRate } = await import("@/lib/fx");
    vi.mocked(getFxRate).mockImplementationOnce((async () => {
      await asOwner(() =>
        db
          .update(organisations)
          .set({ defaultCurrency: "GBP" })
          .where(eq(organisations.id, ORG)),
      );
      return { kind: "Hit", value: { rate: { toFixed: () => "0.92000000" } } };
    }) as never);
    const before = await counts();
    try {
      const err = await refusal(
        "create_invoice",
        sale({ currencyCode: "USD", lines: [flat("10")] }),
      );
      expect(err.code).toBe("internal");
      expect((await counts()).docs).toBe(before.docs);
    } finally {
      await asOwner(() =>
        db
          .update(organisations)
          .set({ defaultCurrency: "EUR" })
          .where(eq(organisations.id, ORG)),
      );
    }
  });
});

describe("due date and number", () => {
  const due = async (contactId: string | undefined, over: object = {}) =>
    (
      await ok(
        "create_invoice",
        sale({ issueDate: "2026-01-31", contactId, ...over }),
      )
    ).dueDate;

  it("T-5 terms of 30 days give 2026-03-02, 0 days the issue date, none no date", async () => {
    expect(await due(c.net30)).toBe("2026-03-02");
    expect(await due(c.net0)).toBe("2026-01-31");
    expect(await due(c.a)).toBeNull();
    expect(await due(c.net30, { dueDate: null })).toBeNull();
    expect(await due(c.net30, { dueDate: "2026-02-15" })).toBe("2026-02-15");
  });

  it("T-5 a due date before the issue date is refused; a bill and a credit note get none", async () => {
    const err = await refusal(
      "create_invoice",
      sale({ issueDate: "2026-01-31", dueDate: "2026-01-30" }),
    );
    expect(why(err)).toBe("due_before_issue");
    const bill = await ok("create_bill", {
      issueDate: "2026-01-31",
      currencyCode: "EUR",
      contactId: c.net30,
      lines: [vatLine("10")],
    });
    expect(bill.dueDate).toBeNull();
    const cn = await ok(
      "create_credit_note",
      creditNote({ issueDate: "2026-01-31", contactId: c.net30 }),
    );
    expect(cn.dueDate ?? null).toBeNull();
  });

  it("T-6 the number takes the year of the issue date, and a refused issue leaves the counter", async () => {
    const [series] = await asOwner(() =>
      db
        .insert(documentSeries)
        .values({
          orgId: ORG,
          kind: "invoice",
          prefix: "YR-",
          includeYear: true,
        })
        .returning(),
    );
    const refused = await refusal(
      "create_issued_invoice",
      sale({ seriesId: series.id, lines: [], issueDate: "2025-12-31" }),
    );
    expect(why(refused)).toBe("empty_document");
    // The clock says 2026; the issue date says 2025.
    const first = await ok(
      "create_issued_invoice",
      sale({ seriesId: series.id, issueDate: "2025-12-31" }),
    );
    expect(first.number).toBe("YR-2025-0001");
  });
});

describe("credits", () => {
  it("T-7 a credit of 24.00 leaves 100.00; 100.01 is refused with 100.00 left; 100.00 settles it", async () => {
    const a = await invoice("100");
    expect(a.totals.payableTotal).toBe("124.00");
    const first = await issuedCredit("24", links(a.id));
    expect(first.ok).toBe(true);
    expect((await get(a.id)).openBalance).toBe("100.00");
    const over = await refusal(
      "create_issued_credit_note",
      creditNote({ lines: [flat("100.01")], credits: links(a.id) }),
    );
    expect(why(over)).toBe("over_credit");
    expect(remaining(over)).toBe("100.00");
    expect((await issuedCredit("100", links(a.id))).ok).toBe(true);
    expect(await get(a.id)).toMatchObject({
      openBalance: "0.00",
      paymentState: "credited",
    });
  });

  it("T-8 a credit within 0.05 of the total counts as full; the cap itself has no tolerance", async () => {
    const near = await invoice("100");
    await issuedCredit("123.95", links(near.id));
    expect((await get(near.id)).openBalance).toBe("0.00");
    const short = await invoice("100");
    await issuedCredit("123.94", links(short.id));
    expect((await get(short.id)).openBalance).toBe("0.06");
    const edge = await invoice("100");
    await issuedCredit("123.96", links(edge.id));
    const over = await refusal(
      "create_issued_credit_note",
      creditNote({ lines: [flat("0.05")], credits: links(edge.id) }),
    );
    expect(remaining(over)).toBe("0.04");
    expect((await issuedCredit("0.04", links(edge.id))).ok).toBe(true);
  });

  it("T-9 one credit of 186.00 over two invoices: neither is voided before the credit; voiding the credit restores", async () => {
    const a = await invoice("100");
    const b = await invoice("50");
    const cn = (await issuedCredit(
      "186",
      links([a.id, "124.00"], [b.id, "62.00"]),
    )) as { ok: true; data: Out };
    expect(cn.ok).toBe(true);
    expect((await get(a.id)).openBalance).toBe("0.00");
    expect((await get(b.id)).openBalance).toBe("0.00");
    const err = await refusal("void_invoice", { id: b.id });
    expect(err.code).toBe("invalid_state");
    expect((err as { nextActions?: string[] }).nextActions).toContain(
      "void_credit_note",
    );
    expect(await get(a.id)).toMatchObject({ paymentState: "credited" });
    expect((await get(b.id)).status).toBe("issued");
    await ok("void_credit_note", { id: cn.data.id });
    expect((await get(a.id)).openBalance).toBe("124.00");
    expect((await get(b.id)).openBalance).toBe("62.00");
    await ok("void_invoice", { id: b.id });
    expect((await get(b.id)).status).toBe("void");
    expect((await get(a.id)).openBalance).toBe("124.00");
  });

  it("T-9 a target voided before the issue refuses the issue and uses no number", async () => {
    const a = await invoice("100");
    const b = await invoice("50");
    const draft = await ok(
      "create_credit_note",
      creditNote({
        lines: [flat("186")],
        credits: links([a.id, "124.00"], [b.id, "62.00"]),
      }),
    );
    await ok("void_invoice", { id: b.id });
    const before = await counts();
    const err = await refusal("issue_credit_note", { id: draft.id });
    expect(why(err)).toBe("void_document");
    expect(await counts()).toEqual(before);
    expect((await get(draft.id, "credit_note")).status).toBe("draft");
    expect((await get(draft.id, "credit_note")).number).toBeNull();
  });

  it("T-10 a split of 60.00 and 40.00 leaves 64.00 and 22.00; amounts are required for several links", async () => {
    const a = await invoice("100");
    const b = await invoice("50");
    await issuedCredit("100", links([a.id, "60.00"], [b.id, "40.00"]));
    expect((await get(a.id)).openBalance).toBe("64.00");
    expect((await get(b.id)).openBalance).toBe("22.00");
    const none = await refusal(
      "create_issued_credit_note",
      creditNote({ lines: [flat("100")], credits: links(a.id, b.id) }),
    );
    expect(why(none)).toBe("amount_required");
    const whole = (await issuedCredit("30", links(a.id))) as {
      data: Out;
    };
    expect((await get(whole.data.id, "credit_note")).links[0].amount).toBe(
      "30.00",
    );
    const c2 = await invoice("100");
    const d2 = await invoice("50");
    const partly = await ok(
      "create_credit_note",
      creditNote({
        lines: [flat("100")],
        credits: links([c2.id, "60.00"], [d2.id, "30.00"]),
      }),
    );
    expect(partly.notices).toContain("credit_partly_unlinked");
    const full = await ok(
      "create_credit_note",
      creditNote({
        lines: [flat("100")],
        credits: links([c2.id, "60.00"], [d2.id, "40.00"]),
      }),
    );
    expect(full.notices).not.toContain("credit_partly_unlinked");
  });

  it("T-11 a failing second link leaves no credit, link, number, outbox row or history row", async () => {
    const a = await invoice("100");
    const foreign = await invoice("50", { contactId: c.b });
    const before = await counts();
    const nums = await numbers();
    const err = await refusal(
      "create_issued_credit_note",
      creditNote({
        lines: [flat("100")],
        credits: links([a.id, "60.00"], [foreign.id, "40.00"]),
      }),
    );
    expect(why(err)).toBe("contact_mismatch");
    expect(await counts()).toEqual(before);
    expect(await numbers()).toEqual(nums);
  });

  it("T-12 a credit on a paid invoice is allowed: open stays 0.00, state paid; voiding the payment makes it credited", async () => {
    const a = await invoice("100");
    const paid = await ok("record_payment_invoice", {
      id: a.id,
      paidOn: "2026-03-11",
      amount: "124.00",
    });
    await issuedCredit("124", links(a.id));
    expect(await get(a.id)).toMatchObject({
      openBalance: "0.00",
      paymentState: "paid",
    });
    await ok("void_payment", { id: paid.paymentId });
    expect(await get(a.id)).toMatchObject({
      openBalance: "0.00",
      paymentState: "credited",
    });
  });

  it("T-13 update replaces the invoice on a draft; a debit note can be credited, a proforma and a quote cannot", async () => {
    const a = await invoice("100");
    const b = await invoice("50");
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("30")], credits: links(a.id) }),
    );
    const saved = await ok("update_credit_note", {
      id: draft.id,
      credits: links(b.id),
    });
    expect(saved.links.map((l: Out) => l.documentId)).toEqual([b.id]);
    expect(saved.version).not.toBe(draft.version);
    expect((await get(a.id)).openBalance).toBe("124.00");
    await ok("update_credit_note", { id: draft.id, credits: [] });
    expect((await get(draft.id, "credit_note")).links).toEqual([]);
    const debit = await ok("create_issued_debit_note", sale());
    expect((await issuedCredit("10", links(debit.id))).ok).toBe(true);
    const proforma = await ok("create_issued_proforma", sale());
    const quote = await ok("create_quote", sale({ validUntil: "2026-04-10" }));
    for (const target of [proforma.id, quote.id]) {
      const err = await refusal(
        "create_credit_note",
        creditNote({ credits: links(target) }),
      );
      expect(why(err)).toBe("pair");
    }
  });

  it("a draft credit that names itself is refused as a bad pair, not an internal error", async () => {
    const a = await invoice("100");
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("30")], credits: links(a.id) }),
    );
    const err = await refusal("update_credit_note", {
      id: draft.id,
      credits: links(draft.id),
    });
    expect(why(err)).toBe("pair");
  });

  it("an issued credit's links cannot change; an external invoice and another client's are refused", async () => {
    const a = await invoice("100");
    const issued = (await issuedCredit("10", links(a.id))) as { data: Out };
    const err = await refusal("update_credit_note", {
      id: issued.data.id,
      credits: [],
    });
    expect(err.code).toBe("invalid_state");
    const other = await invoice("100", { contactId: c.b });
    expect(
      why(
        await refusal(
          "create_credit_note",
          creditNote({ credits: links(other.id) }),
        ),
      ),
    ).toBe("contact_mismatch");
  });
});

describe("one-step create", () => {
  it("create_issued gives the number, the frozen client and one history row of type issued", async () => {
    const before = await counts();
    const made = await ok("create_issued_invoice", sale({ contactId: c.vat }));
    expect(made).toMatchObject({
      status: "issued",
      counterpartyName: "With VAT",
      counterpartyTaxId: "123456789",
    });
    expect(made.number).toEqual(expect.any(String));
    const after = await counts();
    expect(after.acts).toBe(before.acts + 1);
    const rows = await asOwner(() =>
      db.select().from(activities).where(eq(activities.entityId, made.id)),
    );
    expect(rows.map((r) => r.type)).toEqual(["document.issued"]);
    expect(rows[0].payload).toMatchObject({ created: true });
  });

  it("T-36 the dry run equals the run in every field but id, number and version, and leaves nothing", async () => {
    const a = await invoice("100");
    const input = creditNote({
      lines: [flat("24")],
      credits: links(a.id),
    });
    const before = await counts();
    const dry = (await run("create_issued_credit_note", input, ORG, true)) as {
      ok: true;
      data: Out;
    };
    expect(await counts()).toEqual(before);
    const real = (await run("create_issued_credit_note", input)) as {
      ok: true;
      data: Out;
    };
    const strip = (o: Out) =>
      JSON.parse(
        JSON.stringify(o, (k, v) =>
          ["id", "number", "version", "issuedAt", "documentId"].includes(k) ||
          k === "lineId"
            ? undefined
            : v,
        ),
      );
    expect(dry.ok && real.ok).toBe(true);
    expect(strip(dry.data)).toEqual(strip(real.data));
  });

  it("an attempt used twice gives one document, one number, one link and one history row", async () => {
    const a = await invoice("100");
    const attemptId = "6d0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c11";
    const input = creditNote({
      lines: [flat("24")],
      credits: links(a.id),
      attemptId,
    });
    const before = await counts();
    const one = await ok("create_issued_credit_note", input);
    const two = await ok("create_issued_credit_note", input);
    expect(two.id).toBe(one.id);
    expect([one.replayed, two.replayed]).toEqual([false, true]);
    expect(two.number).toBe(one.number);
    const after = await counts();
    expect(after).toEqual({
      docs: before.docs + 1,
      links: before.links + 1,
      outbox: before.outbox,
      acts: before.acts + 1,
    });
  });

  it("T-34 a document takes 0, 1 and 1,000 lines and refuses 1,001; 1,000 lines issue", async () => {
    const lines = (n: number) => Array.from({ length: n }, () => vatLine("1"));
    for (const n of [0, 1]) {
      await ok("create_invoice", sale({ lines: lines(n) }));
    }
    const big = await ok("create_invoice", sale({ lines: lines(1000) }));
    expect(big.totals.lineNetTotal).toBe("1000.00");
    await ok("issue_invoice", { id: big.id });
    expect(
      (await refusal("create_invoice", sale({ lines: lines(1001) }))).code,
    ).toBe("invalid_input");
    expect(
      why(await refusal("create_issued_invoice", sale({ lines: [] }))),
    ).toBe("empty_document");
  }, 120_000);
});

describe("versions on acts", () => {
  it.each(["issue", "void", "delete", "restore"])(
    "%s with an old version is changed elsewhere and writes nothing",
    async (act) => {
      const made = await ok("create_invoice", sale());
      if (act === "void" || act === "restore") {
        if (act === "void") await ok("issue_invoice", { id: made.id });
        else await ok("delete_invoice", { id: made.id });
      }
      const got = await get(made.id);
      const stale = String(Number(got.version) - 1);
      const before = await counts();
      const err = await refusal(`${act}_invoice`, {
        id: made.id,
        version: stale,
      });
      expect(err.code).toBe("conflict");
      expect(await counts()).toEqual(before);
      const done = await ok(`${act}_invoice`, {
        id: made.id,
        version: got.version,
      });
      expect(done.version).not.toBe(got.version);
    },
  );
});

describe("a synced record linked to a draft", () => {
  it.each(["invoice", "credit_note"])(
    "deleting the %s draft frees its record, and leaves every other record",
    async (kind) => {
      const draft = async () =>
        kind === "invoice"
          ? ok("create_invoice", sale())
          : ok("create_credit_note", creditNote());
      const [gone, kept] = [await draft(), await draft()];
      const record = (documentId: string) =>
        asOwner(async () => {
          const [row] = await db
            .insert(inboxItems)
            .values({
              orgId: ORG,
              kind: kind as "invoice" | "credit_note",
              direction: "sale",
              source: "mydata_received",
              documentId,
              status: INBOX_ITEM_STATUS.MATCHED,
            })
            .returning();
          return row.id;
        });
      const [freed, linked] = [await record(gone.id), await record(kept.id)];
      await ok(`delete_${kind}`, { id: gone.id });
      const state = (id: string) =>
        asOwner(async () => {
          const [row] = await db
            .select()
            .from(inboxItems)
            .where(eq(inboxItems.id, id));
          return [row.status, row.documentId, row.ignoreReason];
        });
      expect(await state(freed)).toEqual([
        INBOX_ITEM_STATUS.UNMATCHED,
        null,
        null,
      ]);
      expect(await state(linked)).toEqual([
        INBOX_ITEM_STATUS.MATCHED,
        kept.id,
        null,
      ]);
    },
  );
});

describe("notices", () => {
  it("a client without a tax ID is noted on a draft and on an issued invoice; with one it is not", async () => {
    const bare = await ok("create_invoice", sale());
    expect(bare.notices).toContain("counterparty_tax_id_missing");
    const issued = await ok("issue_invoice", { id: bare.id });
    expect(issued.notices).toContain("counterparty_tax_id_missing");
    const withId = await ok("create_invoice", sale({ contactId: c.vat }));
    expect(withId.notices).not.toContain("counterparty_tax_id_missing");
    expect(
      (await ok("issue_invoice", { id: withId.id })).notices,
    ).not.toContain("counterparty_tax_id_missing");
    const quote = await ok("create_quote", sale({ validUntil: "2026-04-10" }));
    expect(quote.notices).not.toContain("counterparty_tax_id_missing");
  });
});

describe("T-32 other organisations and T-33 bad values", () => {
  it("another organisation's contact, invoice and document are refused without database text", async () => {
    const theirs = await ok(
      "create_issued_invoice",
      sale({ contactId: c.other }),
      OTHER,
    );
    const before = await counts();
    const calls: [string, object][] = [
      ["create_invoice", sale({ contactId: c.other })],
      ["create_credit_note", creditNote({ credits: links(theirs.id) })],
      [
        "create_invoice",
        sale({ lines: [{ ...vatLine("1"), productId: theirs.id }] }),
      ],
    ];
    for (const [name, input] of calls) {
      const err = await refusal(name, input, ORG);
      expect(["not_found", "invalid_input"]).toContain(err.code);
      expect(err.message).not.toMatch(/violates|constraint|sql|insert/i);
    }
    expect(await counts()).toEqual(before);
  });

  const BAD = [null, "", false, [], 0, "false"];
  const cases = [
    ...[
      "lines",
      "issueDate",
      "dueDate",
      "currencyCode",
      "exchangeRate",
      "pricesIncludeTax",
    ].flatMap((f) => BAD.map((v) => [f, v] as [string, unknown])),
    ...["quantity", "unitPrice"].flatMap((f) =>
      BAD.map((v) => [`line.${f}`, v] as [string, unknown]),
    ),
    ...BAD.map((v) => ["reason", v] as [string, unknown]),
    ...[null, "", false, 0].map((v) => ["credits", v] as [string, unknown]),
    ...[null, "", false, [], 0].map(
      (v) => ["credits.amount", v] as [string, unknown],
    ),
  ].filter(
    ([f, v]) =>
      !(f === "dueDate" && v === null) &&
      !(f === "lines" && Array.isArray(v)) &&
      !(f === "pricesIncludeTax" && v === false),
  );
  it.each(cases)("%s = %j is refused", async (field, value) => {
    const a = await invoice("100");
    const base = creditNote({ credits: links(a.id) });
    let name = "create_invoice";
    let input: Out = sale();
    if (field.startsWith("line.")) {
      input = sale({
        lines: [{ ...vatLine("1"), [field.slice(5)]: value }],
      });
    } else if (field === "reason") {
      name = "create_credit_note";
      input = { ...base, reason: value };
    } else if (field === "credits") {
      name = "create_credit_note";
      input = { ...base, credits: value };
    } else if (field === "credits.amount") {
      name = "create_credit_note";
      input = { ...base, credits: [{ documentId: a.id, amount: value }] };
    } else input = { ...sale(), [field]: value };
    const before = await counts();
    expect((await refusal(name, input)).code).toBe("invalid_input");
    expect(await counts()).toEqual(before);
  });

  it("credits: a document twice, an unknown field and a bad amount are refused", async () => {
    const a = await invoice("100");
    for (const credits of [
      links(a.id, a.id),
      [{ documentId: a.id, extra: 1 }],
      [{ documentId: a.id, amount: "1.234" }],
      [{ documentId: a.id, amount: "0.00" }],
    ]) {
      expect(
        (await refusal("create_credit_note", creditNote({ credits }))).code,
      ).toBe("invalid_input");
    }
    expect(
      (await refusal("create_invoice", sale({ credits: links(a.id) }))).code,
    ).toBe("invalid_input");
  });
});

describe("T-37 roles, T-38 history", () => {
  const input = () => sale();
  it.each(["owner", "admin", "member"] as const)(
    "%s may create and issue",
    async (role) => {
      const r = await execute(
        "create_issued_invoice",
        input(),
        ctxFor(db, { role }) as never,
      );
      expect(r.ok, role).toBe(true);
    },
  );

  it("an accountant is refused on every write and may read", async () => {
    const a = await invoice();
    const ctx = ctxFor(db, { role: "accountant" }) as never;
    for (const name of [
      "create_issued_invoice",
      "create_issued_credit_note",
      "create_issued_debit_note",
      "create_issued_proforma",
      "update_credit_note",
    ]) {
      const r = await execute(name, {}, ctx);
      expect(r.ok ? "ok" : r.error.code, name).toBe("forbidden");
    }
    expect((await execute("get_invoice", { id: a.id }, ctx)).ok).toBe(true);
  });

  it("T-38 an update of credits writes one history row; a refusal and a dry run write none", async () => {
    const a = await invoice("100");
    const draft = await ok(
      "create_credit_note",
      creditNote({ credits: links(a.id) }),
    );
    const trail = () =>
      asOwner(() =>
        db
          .select()
          .from(activities)
          .where(eq(activities.entityId, draft.id))
          .orderBy(asc(activities.createdAt), asc(activities.id)),
      );
    expect((await trail()).map((r) => r.type)).toEqual(["document.created"]);
    await ok("update_credit_note", { id: draft.id, credits: [] });
    const rows = await trail();
    expect(rows.map((r) => r.type)).toEqual([
      "document.created",
      "document.updated",
    ]);
    expect(rows[1]).toMatchObject({ userId: expect.any(String) });
    await refusal("update_credit_note", {
      id: draft.id,
      credits: links("00000000-0000-4000-8000-000000000000"),
    });
    await run(
      "update_credit_note",
      { id: draft.id, credits: links(a.id) },
      ORG,
      true,
    );
    expect(await trail()).toHaveLength(2);
  });
});

describe("DA-1 the client of a credit note stays the client of its invoices", () => {
  it("a contact cannot move while the draft links an invoice; moved with its new links it can", async () => {
    const a = await invoice("100");
    const b = await ok(
      "create_issued_invoice",
      sale({ contactId: c.b, lines: [vatLine("100")] }),
    );
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("50")], credits: links(a.id) }),
    );
    const refused = await refusal("update_credit_note", {
      id: draft.id,
      contactId: c.b,
    });
    expect(why(refused)).toBe("contact_mismatch");
    expect((await get(draft.id, "credit_note")).contactId).toBe(c.a);
    // Moved together with a link to an invoice of the new client.
    const both = await refusal("update_credit_note", {
      id: draft.id,
      contactId: c.b,
      credits: links(a.id),
    });
    expect(why(both)).toBe("contact_mismatch");
    const moved = await ok("update_credit_note", {
      id: draft.id,
      contactId: c.b,
      credits: links(b.id),
    });
    expect(moved.contactId).toBe(c.b);
    expect(moved.links.map((l: Out) => l.documentId)).toEqual([b.id]);
  });

  it("issuing refuses a credit whose client moved behind the link; the invoice keeps 124.00", async () => {
    const a = await invoice("100");
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("50")], credits: links(a.id) }),
    );
    await asOwner(() =>
      db
        .update(documents)
        .set({ contactId: c.b })
        .where(eq(documents.id, draft.id)),
    );
    const err = await refusal("issue_credit_note", { id: draft.id });
    expect(why(err)).toBe("contact_mismatch");
    expect((await get(a.id)).openBalance).toBe("124.00");
    expect((await get(draft.id, "credit_note")).status).toBe("draft");
  });
});

describe("DA-2 lines, currency and links are one change", () => {
  it("100 split 60/40 becomes lines of 50 with one link of 50.00", async () => {
    const a = await invoice("100");
    const b = await invoice("100");
    const draft = await ok(
      "create_credit_note",
      creditNote({
        lines: [flat("100")],
        credits: links([a.id, "60.00"], [b.id, "40.00"]),
      }),
    );
    const saved = await ok("update_credit_note", {
      id: draft.id,
      lines: [flat("50")],
      credits: links([a.id, "50.00"]),
    });
    expect(saved.totals.payableTotal).toBe("50.00");
    expect(saved.links.map((l: Out) => [l.documentId, l.amount])).toEqual([
      [a.id, "50.00"],
    ]);
  });

  it("lines of 200 move to the larger invoice (248.00) in one call; a refused call keeps the old state", async () => {
    const small = await invoice("100");
    const large = await invoice("200");
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("100")], credits: links(small.id) }),
    );
    const refused = await refusal("update_credit_note", {
      id: draft.id,
      lines: [flat("200")],
      credits: links(small.id),
    });
    expect(why(refused)).toBe("over_credit");
    expect(remaining(refused)).toBe("124.00");
    const kept = await get(draft.id, "credit_note");
    expect(kept.totals.payableTotal).toBe("100.00");
    expect(kept.links.map((l: Out) => [l.documentId, l.amount])).toEqual([
      [small.id, "100.00"],
    ]);
    const saved = await ok("update_credit_note", {
      id: draft.id,
      lines: [flat("200")],
      credits: links(large.id),
    });
    expect(saved.links.map((l: Out) => [l.documentId, l.amount])).toEqual([
      [large.id, "200.00"],
    ]);
  });

  it("a currency change with credits: [] passes; without it the link keeps the currency locked", async () => {
    const a = await invoice("100");
    const draft = await ok(
      "create_credit_note",
      creditNote({ lines: [flat("50")], credits: links(a.id) }),
    );
    const locked = await refusal("update_credit_note", {
      id: draft.id,
      currencyCode: "USD",
    });
    expect(why(locked)).toBe("currency_locked");
    const saved = await ok("update_credit_note", {
      id: draft.id,
      currencyCode: "USD",
      credits: [],
    });
    expect(saved).toMatchObject({ currencyCode: "USD", links: [] });
  });
});

describe("DA-3 an attempt that found a draft or a deleted document", () => {
  const attempt = (n: number) => `6d0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c2${n}`;

  it("issue on an attempt that made a draft names the draft and can issue it; then the repeat is a replay", async () => {
    const input = sale({ attemptId: attempt(1) });
    const draft = await ok("create_invoice", input);
    const before = await counts();
    const err = await refusal("create_issued_invoice", input);
    expect(err.code).toBe("conflict");
    expect(why(err)).toBe("replayed_draft");
    expect(err.issues).toContainEqual({
      path: "documentId",
      message: draft.id,
    });
    expect(await counts()).toEqual(before);
    await ok("issue_invoice", { id: draft.id });
    const again = await ok("create_issued_invoice", input);
    expect(again).toMatchObject({ id: draft.id, replayed: true });
    expect(again.number).toEqual(expect.any(String));
  });

  it("a deleted document answers neither call; restore brings it back", async () => {
    const input = sale({ attemptId: attempt(2) });
    const draft = await ok("create_invoice", input);
    await ok("delete_invoice", { id: draft.id });
    for (const name of ["create_invoice", "create_issued_invoice"]) {
      const err = await refusal(name, input);
      expect(err.code).toBe("conflict");
      expect(why(err)).toBe("replayed_deleted");
    }
    await ok("restore_invoice", { id: draft.id });
    expect(await ok("create_invoice", input)).toMatchObject({
      id: draft.id,
      replayed: true,
    });
  });
});

describe("DA-5 and DA-6 rules that tests did not pin", () => {
  it("create_issued asks (R2) and a plain create does not (R1)", () => {
    const named = documentKindCapabilities("invoice", {
      surfaces: ["web"],
    }).map((k) => [k.name, k.risk]);
    expect(named).toContainEqual(["create_issued_invoice", "R2"]);
    expect(named).toContainEqual(["create_invoice", "R1"]);
  });

  it("the schema itself refuses the same invoice twice", async () => {
    const { createDocumentSchema } = await import("@/lib/entities");
    const id = "6d0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c31";
    const parsed = createDocumentSchema("credit_note").safeParse(
      creditNote({ credits: [{ documentId: id }, { documentId: id }] }),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message)).toContain(
      "credit_duplicate",
    );
  });

  it("a credit link on a draft without lines says so, not 'amount'", async () => {
    const a = await invoice("100");
    const err = await refusal(
      "create_credit_note",
      creditNote({ lines: [], credits: links(a.id) }),
    );
    expect(why(err)).toBe("credit_empty");
    const stated = await refusal(
      "create_credit_note",
      creditNote({ lines: [], credits: links([a.id, "10.00"]) }),
    );
    expect(why(stated)).toBe("over_credit");
  });
});
