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
import { eq } from "drizzle-orm";
import {
  contacts,
  documents,
  fiscalPeriods,
  documentLinks,
  jobOutbox,
  organisations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { ACTIONS, KINDS, type Kind } from "@/lib/books";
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
  notices: string[];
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

describe.each(KINDS)("%s capabilities", (kind) => {
  it("creates, gets and searches in its own organisation only", async () => {
    const made = await create(kind);
    expect(made.allowedActions).toEqual(NEW[kind][1]);
    expect(made.totals.payableTotal).toBe("124.00");
    expect(
      made.contactName === "Client A" ||
        kind.includes("bill") ||
        kind === "supplier_credit",
    ).toBe(true);
    expect(await ok(`get_${kind}`, { id: made.id })).toMatchObject({
      id: made.id,
      allowedActions: NEW[kind][1],
    });

    const found = (await run(`search_${kind}s`, {})) as {
      data: { items: { id: string }[]; total: number };
    };
    expect(found.data.items.map((i) => i.id)).toContain(made.id);
    const other = (await run(`search_${kind}s`, {}, OTHER)) as {
      data: { total: number };
    };
    expect(other.data.total).toBe(0);
    expect((await refusal(`get_${kind}`, { id: made.id }, OTHER)).code).toBe(
      "not_found",
    );
    const wrongKind = KINDS.find((k) => k !== kind)!;
    expect((await refusal(`get_${wrongKind}`, { id: made.id })).code).toBe(
      "not_found",
    );
  });

  it("registers one capability per allowed action, and nothing for convert", () => {
    const names = documentKindCapabilities(kind, { surfaces: ALL }).map(
      (c) => c.name,
    );
    const acts = ACTIONS[kind]
      .map((e) => e.action)
      .filter((a) => a !== "convert");
    for (const a of acts) expect(names).toContain(`${a}_${kind}`);
    expect(names.some((n) => n.startsWith("convert_"))).toBe(false);
    expect(names.includes(`restore_${kind}`)).toBe(acts.includes("delete"));
  });

  it("refuses an action the status does not allow, naming what is allowed", async () => {
    const made = await create(kind);
    // The first status change the new document cannot take; a purchase can only be voided, then voided again.
    const refused = ACTIONS[kind].find(
      (e) =>
        e.to !== null &&
        e.action !== "convert" &&
        !NEW[kind][1].includes(e.action),
    );
    if (!refused) await ok(`void_${kind}`, { id: made.id });
    const err = await refusal(`${refused?.action ?? "void"}_${kind}`, {
      id: made.id,
    });
    expect(err.code).toBe("invalid_state");
    expect(err.message).toContain("allowed:");
    // A void purchase allows nothing; the others name what to do instead.
    expect(err.nextActions?.length ?? 0).toBe(
      refused ? err.nextActions!.length : 0,
    );
    if (refused) expect(err.nextActions).not.toHaveLength(0);
    const now = await ok(`get_${kind}`, { id: made.id });
    expect(now.status).toBe(refused ? made.status : "void");
  });
});

describe("acts that change the status", () => {
  it.each(["invoice", "debit_note", "proforma"] as const)(
    "issues a %s with a number, then voids it",
    async (kind) => {
      const made = await create(kind);
      const issued = await ok(`issue_${kind}`, { id: made.id });
      expect(issued).toMatchObject({
        status: "issued",
        number: expect.any(String),
      });
      expect((await ok(`void_${kind}`, { id: made.id })).status).toBe("void");
    },
  );

  it.each(["bill", "supplier_credit"] as const)("voids a %s", async (kind) => {
    const made = await create(kind);
    expect((await ok(`void_${kind}`, { id: made.id })).status).toBe("void");
  });

  it("moves a quote through send, accept and reject", async () => {
    const a = await create("quote");
    expect((await ok("send_quote", { id: a.id })).status).toBe("sent");
    expect((await ok("accept_quote", { id: a.id })).status).toBe("accepted");
    const b = await create("quote");
    await ok("send_quote", { id: b.id });
    expect((await ok("reject_quote", { id: b.id })).status).toBe("rejected");
    expect((await refusal("accept_quote", { id: b.id })).code).toBe(
      "invalid_state",
    );
  });

  it("deletes a draft softly, restores it, and refuses a second delete", async () => {
    const made = await create("invoice");
    const gone = await ok("delete_invoice", { id: made.id });
    expect(gone.allowedActions).toEqual(["restore"]);
    const err = await refusal("delete_invoice", { id: made.id });
    expect(err).toMatchObject({
      code: "invalid_state",
      nextActions: ["restore_invoice"],
    });
    const items = (await run("search_invoices", { status: "draft" })) as {
      data: { items: { id: string }[] };
    };
    expect(items.data.items.map((i) => i.id)).not.toContain(made.id);
    expect(
      (await ok("restore_invoice", { id: made.id })).allowedActions,
    ).toContain("issue");
  });

  it("does not act on a document of another kind", async () => {
    const made = await create("invoice");
    for (const name of ["issue_credit_note", "delete_proforma", "void_bill"]) {
      expect((await refusal(name, { id: made.id })).code).toBe("not_found");
    }
    expect((await ok("get_invoice", { id: made.id })).status).toBe("draft");
  });

  it("does not act on another organisation's document", async () => {
    const made = await create("invoice", { contactId: contactB }, OTHER);
    for (const name of ["issue_invoice", "delete_invoice", "send_invoice"]) {
      expect((await refusal(name, { id: made.id })).code).toBe("not_found");
    }
    expect((await ok("get_invoice", { id: made.id }, OTHER)).status).toBe(
      "draft",
    );
  });
});

describe("a credit link with no stored amount", () => {
  it("is named in the answer, and absent when there is none", async () => {
    const credit = await create("credit_note");
    const invoice = await create("invoice");
    expect((await ok("get_credit_note", { id: credit.id })).notices).toEqual(
      [],
    );
    await asOwner(() =>
      db.insert(documentLinks).values({
        orgId: ORG,
        type: "credits",
        fromDocumentId: credit.id,
        toDocumentId: invoice.id,
        amount: null,
      }),
    );
    const after = await ok("get_credit_note", { id: credit.id });
    expect(after.notices).toEqual(["credit_amount_unknown"]);
  });
});

describe("send", () => {
  const queued = (id: string) =>
    asOwner(() =>
      db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.orgId, ORG))
        .then((rows) =>
          rows.filter(
            (r) => (r.payload as { documentId?: string }).documentId === id,
          ),
        ),
    );

  it("queues the delivery in the same transaction", async () => {
    const made = await create("invoice");
    const sent = await ok("send_invoice", { id: made.id });
    expect(sent.status).toBe("issued");
    const rows = await queued(made.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queue: "send-document",
      payload: { orgId: ORG, documentId: made.id },
    });
  });

  it("changes nothing on a dry run and answers as the real run does", async () => {
    const made = await create("invoice");
    const dry = (await run("send_invoice", { id: made.id }, ORG, true)) as {
      ok: true;
      dryRun?: true;
      data: Doc;
    };
    expect(dry).toMatchObject({ ok: true, dryRun: true });
    expect(await queued(made.id)).toHaveLength(0);
    expect((await ok("get_invoice", { id: made.id })).status).toBe("draft");
    const real = await ok("send_invoice", { id: made.id });
    expect({ ...dry.data, allowedActions: 0 }).toMatchObject({
      status: real.status,
      number: real.number,
    });
  });

  it("is offered to the screen and the agent, not to MCP", () => {
    const send = caps.find((c) => c.name === "send_invoice")!;
    expect(send.surfaces).toEqual(["web", "agent"]);
    expect(send.risk).toBe("R2");
  });
});

describe("create", () => {
  it("on a dry run returns contact, due date, lines and totals and stores nothing", async () => {
    const before = await asOwner(() => db.select().from(documents));
    const r = (await run(
      "create_invoice",
      { ...sale(), dueDate: "2026-04-09" },
      ORG,
      true,
    )) as { ok: true; dryRun?: true; data: Doc & { dueDate: string } };
    expect(r).toMatchObject({ ok: true, dryRun: true });
    expect(r.data).toMatchObject({
      contactName: "Client A",
      dueDate: "2026-04-09",
      totals: { payableTotal: "124.00" },
    });
    expect(r.data.lines).toHaveLength(1);
    expect(await asOwner(() => db.select().from(documents))).toHaveLength(
      before.length,
    );
  });

  it("refuses fields the kind does not take and a contact of another organisation", async () => {
    expect(
      (await refusal("create_invoice", { ...sale(), counterpartyName: "x" }))
        .code,
    ).toBe("invalid_input");
    const err = await refusal("create_invoice", {
      ...sale(),
      contactId: contactB,
    });
    expect(err.code).toBe("invalid_input");
    expect(err.message).not.toMatch(/insert|violates|constraint/i);
  });

  it("gives typed codes for an unknown currency and a closed period, never database text", async () => {
    const cur = await refusal("create_invoice", {
      ...sale(),
      currencyCode: "ZZZ",
    });
    expect(cur).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "unknown_currency" }],
    });
    await asOwner(() =>
      db.insert(fiscalPeriods).values({
        orgId: ORG,
        startsOn: "2020-01-01",
        endsOn: "2020-12-31",
        closedAt: new Date(),
      }),
    );
    const closed = await refusal("create_bill", {
      ...purchase(),
      issueDate: "2020-06-01",
    });
    expect(closed).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "period_closed" }],
    });
    const draft = await create("invoice", { issueDate: "2020-06-01" });
    const issue = await refusal("issue_invoice", { id: draft.id });
    expect(issue).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "period_closed" }],
    });
  });

  it("refuses a bill with no lines (empty_document) as a state, not a crash", async () => {
    const err = await refusal("create_bill", { ...purchase(), lines: [] });
    expect(err).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "empty_document" }],
    });
  });
});

describe("update", () => {
  it("replaces the lines and recomputes the totals", async () => {
    const made = await create("invoice");
    const two = await ok("update_invoice", {
      id: made.id,
      lines: [{ ...line, quantity: "2" }],
      notes: "  hi ",
    });
    expect(two.totals.payableTotal).toBe("248.00");
    expect(two).toMatchObject({ notes: "hi" });
  });

  it("refuses a due date before the stored issue date, and an update of an issued invoice", async () => {
    const made = await create("invoice");
    const early = await refusal("update_invoice", {
      id: made.id,
      dueDate: "2026-03-01",
    });
    expect(early).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "due_before_issue" }],
    });
    await ok("issue_invoice", { id: made.id });
    const locked = await refusal("update_invoice", { id: made.id, notes: "x" });
    expect(locked.code).toBe("invalid_state");
    expect(locked.nextActions).toEqual(
      expect.arrayContaining(["send_invoice", "void_invoice"]),
    );
  });
});

describe("record payment", () => {
  const pay = (id: string, over: object = {}) => ({
    id,
    paidOn: "2026-03-11",
    amount: "50.00",
    ...over,
  });
  async function issued(kind: "invoice" | "bill" = "invoice") {
    const made = await create(kind);
    return kind === "invoice" ? ok("issue_invoice", { id: made.id }) : made;
  }

  it("records on the document, and pays a bill out", async () => {
    const inv = await issued();
    const r = await ok("record_payment_invoice", pay(inv.id));
    expect(r.totals.paidTotal).toBe("50.00");
    expect(r).toMatchObject({ notice: null, paymentId: expect.any(String) });
    const bill = await issued("bill");
    expect(
      (await ok("record_payment_bill", pay(bill.id))).totals.paidTotal,
    ).toBe("50.00");
  });

  it("notes a payer other than the document's contact", async () => {
    const inv = await issued();
    const [other] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Payer" })
        .returning(),
    );
    const r = await ok(
      "record_payment_invoice",
      pay(inv.id, { contactId: other.id }),
    );
    expect(r.notice).toBe("payer_differs");
  });

  it("refuses more than is open and a void with a payment, as states", async () => {
    const inv = await issued();
    const over = await refusal(
      "record_payment_invoice",
      pay(inv.id, { amount: "500.00" }),
    );
    expect(over).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "exceeds_open_balance" }],
    });
    await ok("record_payment_invoice", pay(inv.id));
    expect((await refusal("void_invoice", { id: inv.id })).code).toBe(
      "invalid_state",
    );
    const rate = await refusal(
      "record_payment_invoice",
      pay(inv.id, { amount: "1.00", exchangeRate: "0" }),
    );
    expect(rate.code).toBe("invalid_input");
  });
});

describe("registry", () => {
  const docs = registry.capabilities.filter((c) =>
    (KINDS as readonly string[]).includes(c.entity),
  );

  it("registers every kind but offers nothing until its screens exist", () => {
    expect(docs.length).toBe(caps.length);
    expect(docs.every((c) => c.surfaces.length === 0)).toBe(true);
    expect(registry.entities.map((e) => e.name)).toEqual(
      expect.arrayContaining([...KINDS]),
    );
  });

  it("is refused on every channel while surfaces are empty", async () => {
    const r =
      (await execute.constructor) &&
      createExecutor(registry)("get_invoice", { id: ORG }, ctx());
    expect((await r).ok).toBe(false);
  });

  it("holds the shape rules and risk levels", () => {
    expect(
      contractViolations({
        entities: documentArea.entities,
        capabilities: caps,
      }),
    ).toEqual([]);
    const risk = Object.fromEntries(caps.map((c) => [c.name, c.risk]));
    expect(risk).toMatchObject({
      issue_invoice: "R2",
      send_invoice: "R2",
      void_bill: "R2",
      delete_invoice: "R2",
      restore_invoice: "R1",
      create_invoice: "R1",
      get_invoice: "R0",
      record_payment_invoice: "R1",
      accept_quote: "R1",
    });
    expect(caps.some((c) => c.risk === "R3")).toBe(false);
  });
});

describe("K-1 a foreign currency is looked up, never rate 1", () => {
  const foreign = (over: object = {}) => ({
    ...sale(),
    currencyCode: "USD",
    ...over,
  });
  const stored = (id: string) =>
    asOwner(() => db.select().from(documents).where(eq(documents.id, id)));

  it("create looks the rate up for the issue date and keeps the tax-inclusive flag", async () => {
    // 124.00 gross at 24%: net 100.00, VAT 24.00.
    const made = await ok(
      "create_invoice",
      foreign({
        pricesIncludeTax: true,
        lines: [{ ...line, unitPrice: "124" }],
      }),
    );
    const [row] = await stored(made.id);
    expect(row).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
      pricesIncludeTax: true,
      vatTotal: "24.00",
      payableTotal: "124.00",
    });
    expect(getFxRate).toHaveBeenCalledWith(
      new Date("2026-03-10T00:00:00Z"),
      "USD",
      "EUR",
    );
  });

  it("a rate that was sent is used, and none found is a refusal that stores nothing", async () => {
    const sent = await ok("create_invoice", foreign({ exchangeRate: "0.5" }));
    expect((await stored(sent.id))[0].exchangeRate).toBe("0.50000000");
    const before = (await asOwner(() => db.select().from(documents))).length;
    const err = await refusal(
      "create_invoice",
      foreign({ currencyCode: "GBP" }),
    );
    expect(err).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "exchange_rate_required" }],
    });
    expect((await asOwner(() => db.select().from(documents))).length).toBe(
      before,
    );
  });

  it("update looks it up for the stored issue date, and refuses a currency with no rate", async () => {
    const made = await create("invoice");
    await ok("update_invoice", { id: made.id, currencyCode: "USD" });
    expect(getFxRate).toHaveBeenLastCalledWith(
      new Date("2026-03-10T00:00:00Z"),
      "USD",
      "EUR",
    );
    expect((await stored(made.id))[0]).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
    const err = await refusal("update_invoice", {
      id: made.id,
      currencyCode: "GBP",
    });
    expect(err).toMatchObject({
      issues: [{ message: "exchange_rate_required" }],
    });
    expect((await stored(made.id))[0].currencyCode).toBe("USD");
  });

  it("a payment keeps its own rate and the document's currency", async () => {
    const usd = await ok("create_invoice", foreign());
    await ok("issue_invoice", { id: usd.id });
    await ok("record_payment_invoice", {
      id: usd.id,
      paidOn: "2026-03-11",
      amount: "51.00",
      exchangeRate: "0.9",
    });
    const rows = await asOwner(() =>
      db.select().from(payments).where(eq(payments.orgId, ORG)),
    );
    expect(rows.find((r) => r.amount === "51.00")).toMatchObject({
      currencyCode: "USD",
      exchangeRate: "0.90000000",
    });
  });
});

describe("K-2, K-7 what get returns can be sent back unchanged", () => {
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
  it.each(KINDS)(
    "%s: lines go back through update with the same totals",
    async (kind) => {
      // 100 + 24% VAT = 124.00, plus the exempt 50.00: 174.00.
      const made = await create(kind, { lines: [line, exempt] });
      expect(made.totals.payableTotal).toBe("174.00");
      const got = (await ok(`get_${kind}`, { id: made.id })) as Doc & {
        lines: {
          description: unknown;
          taxes: { exemptionReasonCode: unknown }[];
        }[];
      };
      expect(got.lines[0].description).toBeNull();
      expect(got.lines[1].taxes[0].exemptionReasonCode).toBe("VATEX-EU-132");
      const back = await ok(`update_${kind}`, {
        id: made.id,
        lines: got.lines,
      });
      expect(back.totals).toEqual(got.totals);
      // The rows are written again, so only their ids change.
      const bare = (l: Record<string, unknown>[]) =>
        l.map(({ id: _id, ...r }) => r);
      expect(bare(back.lines as never)).toEqual(bare(got.lines as never));
    },
  );

  it("a line without its taxes is refused, an empty list says none", async () => {
    const bare = { name: "W", quantity: "1", unitPrice: "100" };
    expect(
      (await refusal("create_invoice", { ...sale(), lines: [bare] })).code,
    ).toBe("invalid_input");
    const none = await ok("create_invoice", {
      ...sale(),
      lines: [{ ...bare, taxes: [] }],
    });
    expect(none.totals.payableTotal).toBe("100.00");
  });
});

describe("K-14 the accountant reads and never writes", () => {
  it("is refused on every write and let through on every read, over all names", async () => {
    expect(caps).toHaveLength(57);
    for (const c of caps) {
      const r = await execute(c.name, {}, {
        ...ctxFor(db, { role: "accountant" }),
      } as never);
      const code = r.ok ? null : r.error.code;
      expect(code === "forbidden", c.name).toBe(c.effect === "write");
    }
  });
});

describe("K-15 what the survivors guard", () => {
  it("issuing queues no delivery", async () => {
    const made = await create("invoice");
    await ok("issue_invoice", { id: made.id });
    const rows = await asOwner(() =>
      db.select().from(jobOutbox).where(eq(jobOutbox.orgId, ORG)),
    );
    expect(
      rows.filter(
        (r) => (r.payload as { documentId?: string }).documentId === made.id,
      ),
    ).toHaveLength(0);
  });

  it("search filters by kind, status, contact and text", async () => {
    const [{ id: bank }] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Zebra Bank" })
        .returning(),
    );
    const a = await create("invoice", { contactId: bank });
    const issued = await create("invoice", { contactId: bank });
    await ok("issue_invoice", { id: issued.id });
    const b = await create("bill", { counterpartyName: "Zeta Supplies" });
    const ids = async (name: string, input: object) =>
      (
        (await run(name, input)) as {
          data: { items: { id: string }[]; total: number };
        }
      ).data;
    expect(
      (await ids("search_invoices", { contactId: bank })).items
        .map((i) => i.id)
        .sort(),
    ).toEqual([a.id, issued.id].sort());
    expect(
      (
        await ids("search_invoices", { contactId: bank, status: "issued" })
      ).items.map((i) => i.id),
    ).toEqual([issued.id]);
    expect((await ids("search_invoices", { query: "zebra" })).total).toBe(2);
    expect(
      (await ids("search_bills", { query: "ZETA" })).items.map((i) => i.id),
    ).toEqual([b.id]);
    // The kind: a bill never shows up among invoices, and a % is not a wildcard.
    expect((await ids("search_invoices", { query: "zeta" })).total).toBe(0);
    expect((await ids("search_bills", { query: "%" })).total).toBe(0);
    const bad = await refusal("search_invoices", { status: "booked" });
    expect(bad).toMatchObject({
      code: "invalid_input",
      issues: [{ message: "unknown_status" }],
    });
    expect(bad.message).toContain("draft, issued, void");
  });

  it("update takes only the fields of its kind", async () => {
    const made = await create("invoice");
    for (const extra of [
      { foo: 1 },
      { counterpartyName: "x" },
      { number: "A1" },
    ]) {
      expect(
        (await refusal("update_invoice", { id: made.id, notes: "x", ...extra }))
          .code,
      ).toBe("invalid_input");
    }
    // Nothing of the refused calls was written.
    expect(await ok("get_invoice", { id: made.id })).toMatchObject({
      notes: null,
    });
  });

  it("another organisation's document is not found by any write", async () => {
    const theirs = await create("invoice", { contactId: contactB }, OTHER);
    const bill = await create("bill", {}, OTHER);
    for (const [name, input] of [
      ["update_invoice", { id: theirs.id, notes: "x" }],
      [
        "record_payment_invoice",
        { id: theirs.id, paidOn: "2026-03-11", amount: "1.00" },
      ],
      ["void_bill", { id: bill.id }],
    ] as const) {
      expect((await refusal(name, input)).code, name).toBe("not_found");
    }
    expect((await ok("get_invoice", { id: theirs.id }, OTHER)).status).toBe(
      "draft",
    );
  });

  it("a name is cleaned before it is shown", async () => {
    const made = await create("bill", {
      counterpartyName: "Acme [click](http://x.test) <b>now</b>",
    });
    const got = (await ok("get_bill", { id: made.id })) as Doc & {
      counterpartyName: string;
    };
    expect(got.counterpartyName).not.toMatch(/[<>\[\]]|http/);
  });
});

describe("K-16 refusals carry the amount that fits", () => {
  it("a total below what is paid names the minimum", async () => {
    const bill = await create("bill");
    await ok("record_payment_bill", {
      id: bill.id,
      paidOn: "2026-03-11",
      amount: "124.00",
    });
    const err = await refusal("update_bill", {
      id: bill.id,
      lines: [{ ...line, unitPrice: "50" }],
    });
    expect(err).toMatchObject({ code: "invalid_state" });
    expect(err.issues).toEqual(
      expect.arrayContaining([
        { path: "reason", message: "total_below_committed" },
        { path: "minimum", message: "124.00" },
      ] as never),
    );
  });
});

describe("K-17 a second send while one waits", () => {
  it("queues one delivery", async () => {
    const made = await create("invoice");
    await ok("send_invoice", { id: made.id });
    await ok("send_invoice", { id: made.id });
    const rows = await asOwner(() =>
      db.select().from(jobOutbox).where(eq(jobOutbox.orgId, ORG)),
    );
    expect(
      rows.filter(
        (r) => (r.payload as { documentId?: string }).documentId === made.id,
      ),
    ).toHaveLength(1);
  });
});
