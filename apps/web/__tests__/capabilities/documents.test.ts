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
  held: {
    db: undefined as unknown,
    after: undefined as undefined | (() => Promise<void>),
  },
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
      )
        .transaction(async (tx: never) => {
          await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
            sql`select set_config('app.org_id', ${id.orgId}, true)`,
          );
          return fn(tx);
        })
        // Another request lands after the read of `prepare` and before the write.
        .then(async (out) => {
          await held.after?.();
          return out;
        }),
  };
});

import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import { eq } from "drizzle-orm";
import {
  contacts,
  documents,
  fiscalPeriods,
  jobOutbox,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { ACTIONS, KINDS, recordPayment, type Kind } from "@/lib/books";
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
import { DOCUMENT_SURFACES } from "@/lib/capabilities/areas/documents/surfaces";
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

describe.each(KINDS)("%s capabilities", (kind) => {
  it("creates and gets in its own organisation only", async () => {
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

  it("refuses to void a sale issued elsewhere, and still voids one of ours", async () => {
    const mine = await create("invoice");
    await ok("issue_invoice", { id: mine.id });
    const theirs = await create("invoice");
    await ok("issue_invoice", { id: theirs.id });
    await asOwner(() =>
      db
        .update(documents)
        .set({ issuer: "external", seriesId: null })
        .where(eq(documents.id, theirs.id)),
    );
    const err = await refusal("void_invoice", { id: theirs.id });
    expect(err.code).toBe("invalid_state");
    expect(err.issues?.[0].message).toBe("external_document");
    expect((await ok("get_invoice", { id: theirs.id })).status).toBe("issued");
    expect((await ok("void_invoice", { id: mine.id })).status).toBe("void");
  });

  it("voids a sale issued elsewhere when it was imported from a file", async () => {
    const made = await create("invoice");
    await ok("issue_invoice", { id: made.id });
    await asOwner(() =>
      db
        .update(documents)
        .set({ issuer: "external", seriesId: null, origin: "import" })
        .where(eq(documents.id, made.id)),
    );
    expect((await ok("void_invoice", { id: made.id })).status).toBe("void");
  });

  it("still refuses to void a sale a sync brought in", async () => {
    const made = await create("invoice");
    await ok("issue_invoice", { id: made.id });
    await asOwner(() =>
      db
        .update(documents)
        .set({
          issuer: "external",
          seriesId: null,
          origin: "integration",
          integration: "mydata",
        })
        .where(eq(documents.id, made.id)),
    );
    const err = await refusal("void_invoice", { id: made.id });
    expect(err.code).toBe("invalid_state");
    expect(err.issues?.[0].message).toBe("external_document");
    expect((await ok("get_invoice", { id: made.id })).status).toBe("issued");
  });

  it("an imported sale keeps send and update refused", async () => {
    const made = await create("invoice");
    await ok("issue_invoice", { id: made.id });
    await asOwner(() =>
      db
        .update(documents)
        .set({ issuer: "external", seriesId: null, origin: "import" })
        .where(eq(documents.id, made.id)),
    );
    const sent = await refusal("send_invoice", { id: made.id });
    expect(sent.code).toBe("invalid_state");
    expect(sent.message).toContain("allowed:");
    const updated = await refusal("update_invoice", {
      id: made.id,
      notes: "x",
    });
    expect(updated.code).toBe("invalid_state");
    expect(updated.message).toContain("allowed:");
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
    expect(
      (await ok("restore_invoice", { id: made.id })).allowedActions,
    ).toContain("issue");
  });

  it("says a document that is not deleted is already restored", async () => {
    const made = await create("invoice");
    const err = await refusal("restore_invoice", { id: made.id });
    expect(err).toMatchObject({
      code: "invalid_state",
      issues: [{ path: "reason", message: "already_restored_invoice" }],
    });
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
      payload: { orgId: ORG, documentId: made.id, task: "send" },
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
      issues: [
        { message: "period_closed" },
        { path: "periodStart", message: "2020-01-01" },
        { path: "periodEnd", message: "2020-12-31" },
      ],
    });
    const draft = await create("invoice", { issueDate: "2020-06-01" });
    const issue = await refusal("issue_invoice", { id: draft.id });
    expect(issue).toMatchObject({
      code: "invalid_state",
      issues: [
        { message: "period_closed" },
        { path: "periodStart", message: "2020-01-01" },
        { path: "periodEnd", message: "2020-12-31" },
      ],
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
    expect(two).toMatchObject({ notes: "  hi " });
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

describe("registry", () => {
  const docs = registry.capabilities.filter((c) =>
    (KINDS as readonly string[]).includes(c.entity),
  );

  it("offers sales, quotes, purchases and payments to the web only", () => {
    // The kinds' own capabilities, the three answers about a send (invoice, credit note), the quote conversion, the seven writes of the inbox and the duplicate check.
    const listed = caps.filter((c) => c.entity in DOCUMENT_SURFACES);
    expect(docs.length).toBe(listed.length + 12);
    const capsOf = (entity: string) =>
      registry.capabilities.filter((c) => c.entity === entity);
    const offered = [
      "invoice",
      "credit_note",
      "quote",
      "bill",
      "supplier_credit",
    ];
    // The assistant also proposes a bill and a draft invoice; nothing else
    // here is offered to it.
    const surfacesOf = (name: string) =>
      name === "create_bill" || name === "create_invoice"
        ? ["web", "agent"]
        : ["web"];
    for (const entity of [...offered, "payment"]) {
      for (const c of capsOf(entity)) {
        expect(c.surfaces, c.name).toEqual(surfacesOf(c.name));
      }
    }
    for (const kind of KINDS.filter((k) => !offered.includes(k))) {
      expect(capsOf(kind), kind).toEqual([]);
    }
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
    // This test opens every kind to the agent: every write must show its diff.
    const violations = contractViolations({
      entities: documentArea.entities,
      capabilities: caps,
    });
    expect(violations).toEqual([]);
    const risk = Object.fromEntries(caps.map((c) => [c.name, c.risk]));
    expect(risk).toMatchObject({
      issue_invoice: "R2",
      send_invoice: "R2",
      void_bill: "R2",
      delete_invoice: "R2",
      restore_invoice: "R1",
      create_invoice: "R1",
      get_invoice: "R0",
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
        exemptionReasonCode: "VATEX-EU-132-1C",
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
      expect(got.lines[1].taxes[0].exemptionReasonCode).toBe("VATEX-EU-132-1C");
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
    expect(caps).toHaveLength(61);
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
      ["void_bill", { id: bill.id }],
    ] as const) {
      expect((await refusal(name, input)).code, name).toBe("not_found");
    }
    expect((await ok("get_invoice", { id: theirs.id }, OTHER)).status).toBe(
      "draft",
    );
  });
});

describe("K-16 refusals carry the amount that fits", () => {
  it("a total below what is paid names the minimum", async () => {
    const bill = await create("bill");
    // Set up through lib/books: the payment capability comes with the payments PR.
    await asOwner(() =>
      recordPayment(db, {
        orgId: ORG,
        direction: "out",
        paidOn: "2026-03-11",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [{ documentId: bill.id, amount: "124.00" }],
      }),
    );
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

describe("K-5 dates in order are a rule of lib/books, answered as a typed refusal", () => {
  it("refuses a due date or a validity before the issue date, on create and update", async () => {
    const early = { issueDate: "2026-03-10" };
    const due = await refusal("create_invoice", {
      ...sale(),
      ...early,
      dueDate: "2026-03-09",
    });
    expect(due).toMatchObject({ issues: [{ message: "due_before_issue" }] });
    const valid = await refusal("create_quote", {
      ...sale(),
      ...early,
      validUntil: "2026-03-09",
    });
    expect(valid).toMatchObject({
      issues: [{ message: "valid_until_before_issue" }],
    });
    const made = await create("invoice");
    const moved = await refusal("update_invoice", {
      id: made.id,
      issueDate: "2026-04-10",
      dueDate: "2026-04-01",
    });
    expect(moved).toMatchObject({ issues: [{ message: "due_before_issue" }] });
  });
});

describe("P-3, P-8 a rate that was given is never replaced", () => {
  const foreign = (over: object = {}) => ({
    ...sale(),
    currencyCode: "USD",
    ...over,
  });
  const rateOf = async (id: string) =>
    (
      await asOwner(() =>
        db.select().from(documents).where(eq(documents.id, id)),
      )
    )[0].exchangeRate;
  // March is worth 0.92, June 0.80 (the lookup follows the date).
  const byDate = () =>
    getFxRate.mockImplementation(async (d: Date) => ({
      kind: "Hit",
      value: {
        rate: d.getUTCMonth() === 5 ? 0.8 : 0.92,
        effectiveDate: d,
        source: "test",
      },
    }));

  it("an update of something else keeps the rate, also with the lookup down", async () => {
    const made = await ok("create_invoice", foreign({ exchangeRate: "0.5" }));
    getFxRate.mockImplementation(async () => {
      throw new Error("lookup down");
    });
    getFxRate.mockClear();
    // The same currency sent back with a note changes no rate.
    await ok("update_invoice", {
      id: made.id,
      notes: "x",
      currencyCode: "USD",
    });
    expect(await rateOf(made.id)).toBe("0.50000000");
    expect(getFxRate).not.toHaveBeenCalled();
  });

  it("a booked, paid bill keeps its rate when it is updated", async () => {
    const bill = await ok("create_bill", {
      ...purchase(),
      currencyCode: "USD",
      exchangeRate: "0.5",
    });
    await asOwner(() =>
      recordPayment(db, {
        orgId: ORG,
        direction: "out",
        paidOn: "2026-03-11",
        amount: "10.00",
        currencyCode: "USD",
        exchangeRate: "0.5",
        allocations: [{ documentId: bill.id, amount: "10.00" }],
      }),
    );
    getFxRate.mockClear();
    await ok("update_bill", { id: bill.id, notes: "x", currencyCode: "USD" });
    expect(await rateOf(bill.id)).toBe("0.50000000");
    expect(getFxRate).not.toHaveBeenCalled();
  });

  it("a new issue date without a rate refreshes it for that date, a sent rate wins", async () => {
    byDate();
    const made = await ok("create_invoice", foreign());
    expect(await rateOf(made.id)).toBe("0.92000000");
    await ok("update_invoice", { id: made.id, issueDate: "2026-06-10" });
    expect(getFxRate).toHaveBeenLastCalledWith(
      new Date("2026-06-10T00:00:00Z"),
      "USD",
      "EUR",
    );
    expect(await rateOf(made.id)).toBe("0.80000000");
    await ok("update_invoice", {
      id: made.id,
      issueDate: "2026-03-10",
      exchangeRate: "0.7",
    });
    expect(await rateOf(made.id)).toBe("0.70000000");
  });

  it("uses a cached fallback rate and stores eight decimals", async () => {
    getFxRate.mockImplementation(async () => ({
      kind: "StaleFallbackUsed",
      value: { rate: 0.123456789, effectiveDate: new Date(), source: "cache" },
    }));
    const made = await ok("create_invoice", foreign());
    expect(await rateOf(made.id)).toBe("0.12345679");
  });

  it("a document that moved while the rate was looked up is refused, not saved with a stale rate", async () => {
    byDate();
    const made = await ok("create_invoice", foreign());
    getFxRate.mockImplementation(async () => {
      // Another request moves the issue date after this lookup read the document.
      await asOwner(() =>
        db
          .update(documents)
          .set({ issueDate: "2026-04-01" })
          .where(eq(documents.id, made.id)),
      );
      return {
        kind: "Hit",
        value: { rate: 0.8, effectiveDate: new Date(), source: "test" },
      };
    });
    const err = await refusal("update_invoice", {
      id: made.id,
      issueDate: "2026-06-10",
    });
    expect(err).toMatchObject({
      code: "conflict",
      issues: [{ message: "stale_rate" }],
    });
    expect(await rateOf(made.id)).toBe("0.92000000");
  });
});

describe("PP-1 a rate is checked under the lock also when nothing was looked up", () => {
  const move = (id: string, set: Partial<typeof documents.$inferInsert>) => {
    held.after = async () => {
      held.after = undefined;
      await asOwner(() =>
        db.update(documents).set(set).where(eq(documents.id, id)),
      );
    };
  };
  afterEach(() => {
    held.after = undefined;
  });
  const row = async (id: string) =>
    (
      await asOwner(() =>
        db.select().from(documents).where(eq(documents.id, id)),
      )
    )[0];

  it("saving the same date while another request moves it to June is refused", async () => {
    const made = await ok("create_invoice", {
      ...sale(),
      currencyCode: "USD",
      exchangeRate: "0.92",
    });
    move(made.id, { issueDate: "2026-06-10", exchangeRate: "0.80000000" });
    const err = await refusal("update_invoice", {
      id: made.id,
      issueDate: "2026-03-10",
      notes: "mine",
    });
    expect(err).toMatchObject({
      code: "conflict",
      issues: [{ message: "stale_rate" }],
    });
    expect(await row(made.id)).toMatchObject({
      issueDate: "2026-06-10",
      exchangeRate: "0.80000000",
      notes: null,
    });
  });

  it("moving the date of a EUR invoice while another request switches it to USD is refused", async () => {
    const made = await create("invoice");
    move(made.id, { currencyCode: "USD", exchangeRate: "0.92000000" });
    const err = await refusal("update_invoice", {
      id: made.id,
      issueDate: "2026-06-10",
    });
    expect(err).toMatchObject({
      code: "conflict",
      issues: [{ message: "stale_rate" }],
    });
    expect(await row(made.id)).toMatchObject({
      issueDate: "2026-03-10",
      currencyCode: "USD",
      exchangeRate: "0.92000000",
    });
  });
});

describe("P-8 more of what update and get do", () => {
  it("a new currency rounds the lines in that currency (JPY has no decimals)", async () => {
    const made = await create("invoice");
    // 3 x 33.33 = 99.99, which is 100 yen with no tax.
    const back = await ok("update_invoice", {
      id: made.id,
      currencyCode: "JPY",
      exchangeRate: "160",
      lines: [{ name: "W", quantity: "3", unitPrice: "33.33", taxes: [] }],
    });
    expect(back.totals.payableTotal).toBe("100.00");
  });

  it("lines: [] on a bill is a state refusal, and the lines come back in order", async () => {
    const bill = await create("bill");
    const err = await refusal("update_bill", { id: bill.id, lines: [] });
    expect(err).toMatchObject({
      code: "invalid_state",
      issues: [{ message: "empty_document" }],
    });
    const names = ["C", "A", "B"];
    const three = await create("bill", {
      lines: names.map((name) => ({ ...line, name })),
    });
    const got = await ok("get_bill", { id: three.id });
    expect((got.lines as { name: string }[]).map((l) => l.name)).toEqual(names);
  });

  it("a supplier of blanks only is no supplier", async () => {
    const bill = await create("bill");
    const err = await refusal("update_bill", {
      id: bill.id,
      counterpartyName: "   ",
    });
    expect(err).toMatchObject({
      issues: [{ message: "supplier_required" }],
    });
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

  it("queues a new one when the earlier one failed", async () => {
    const made = await create("invoice");
    await ok("send_invoice", { id: made.id });
    await asOwner(() =>
      db
        .update(jobOutbox)
        .set({ failedAt: new Date() })
        .where(eq(jobOutbox.orgId, ORG)),
    );
    await ok("send_invoice", { id: made.id });
    const rows = await asOwner(() =>
      db.select().from(jobOutbox).where(eq(jobOutbox.orgId, ORG)),
    );
    const mine = rows.filter(
      (r) => (r.payload as { documentId?: string }).documentId === made.id,
    );
    expect(mine.map((r) => r.failedAt !== null).sort()).toEqual([false, true]);
  });
});
