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

import { asc, eq } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  auditEvents,
  contacts,
  fiscalPeriods,
  organisations,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createExecutor,
  defineRegistry,
  type Surface,
} from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { fiscalPeriodArea } from "@/lib/capabilities/areas/fiscal-period";
import type { Role } from "@/lib/permissions";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
// Bills are not offered yet, so the factory builds them here.
const execute = createExecutor(
  defineRegistry([...documentArea.entities, ...fiscalPeriodArea.entities], [
    ...fiscalPeriodArea.capabilities,
    ...documentKindCapabilities("bill", { surfaces: ["web"] }),
    ...documentKindCapabilities("invoice", { surfaces: ["web"] }),
    ...paymentCapabilities({ surfaces: ["web"] }),
  ] as never),
);

let db: Db;
let teardown: () => Promise<void>;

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
});
afterAll(() => teardown());
beforeEach(async () => {
  await db.delete(fiscalPeriods);
  await db.delete(auditEvents);
  await asRole(db as unknown as TestDatabase, "opentab_app");
});
afterEach(() => resetRole(db as unknown as TestDatabase));

type As = { org?: string; role?: Role; channel?: Surface };
function run(name: string, input: unknown, as: As = {}) {
  const base = ctxFor(db, { role: as.role, channel: as.channel });
  return execute(name, input, {
    ...base,
    principal: { ...base.principal, orgId: as.org ?? ORG },
  });
}
type Out = Record<string, any>;
async function ok(name: string, input: unknown, as: As = {}): Promise<Out> {
  const r = await run(name, input, as);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as { data: Out }).data;
}
async function refusal(name: string, input: unknown, as: As = {}) {
  const r = await run(name, input, as);
  expect(r.ok, name).toBe(false);
  const { error } = r as {
    error: { code: string; issues?: { path: string; message: string }[] };
  };
  return { code: error.code, reason: error.issues?.[0]?.message };
}

const january = { startsOn: "2026-01-01", endsOn: "2026-01-31" };
const close = (range = january, as: As = {}) =>
  ok("close_fiscal_period", range, as);
const listed = async (as: As = {}) =>
  (await ok("search_fiscal_periods", {}, as)).items as Out[];

const bill = (issueDate: string) => ({
  issueDate,
  currencyCode: "EUR",
  counterpartyName: "Supplier SA",
  lines: [
    {
      name: "Goods",
      quantity: "1",
      unitPrice: "50",
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});

describe("closing and reopening a period", () => {
  it("P1: refuses a new bill, an edit, a void and a payment dated 31 January; 1 February works", async () => {
    const early = await ok("create_bill", bill("2026-01-31"));
    await resetRole(db as unknown as TestDatabase);
    const [client] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client SA" })
      .returning();
    await asRole(db as unknown as TestDatabase, "opentab_app");
    const draft = await ok("create_invoice", {
      contactId: client.id,
      issueDate: "2026-01-31",
      currencyCode: "EUR",
      lines: bill("2026-01-31").lines,
    });
    await close();

    for (const [name, input] of [
      ["create_bill", bill("2026-01-31")],
      ["issue_invoice", { id: draft.id }],
      ["update_bill", { id: early.id, notes: "late note" }],
      ["void_bill", { id: early.id, reason: "mistake" }],
      [
        "record_payment_bill",
        { id: early.id, paidOn: "2026-01-31", amount: "62.00" },
      ],
    ] as const) {
      const r = await run(name, input);
      expect(r, name).toMatchObject({
        ok: false,
        error: {
          issues: [
            { path: "reason", message: "period_closed" },
            { path: "periodStart", message: january.startsOn },
            { path: "periodEnd", message: january.endsOn },
          ],
        },
      });
    }
    await ok("create_bill", bill("2026-02-01"));
    // A record of the closed month can still be paid with a later date.
    await ok("record_payment_bill", {
      id: early.id,
      paidOn: "2026-02-01",
      amount: "62.00",
    });
  });

  it("P2: after a reopen the save works, and both steps are audited", async () => {
    const period = await close();
    expect(await refusal("create_bill", bill("2026-01-15"))).toMatchObject({
      reason: "period_closed",
    });

    const reopened = await ok("reopen_fiscal_period", { id: period.id });
    expect(reopened).toMatchObject({ id: period.id, closed: false });
    await ok("create_bill", bill("2026-01-15"));

    await resetRole(db as unknown as TestDatabase);
    const rows = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.entity, "fiscal_period"))
      .orderBy(asc(auditEvents.occurredAt));
    expect(rows.map((r) => [r.capability, r.entityId, r.outcome])).toEqual([
      ["close_fiscal_period", period.id, "ok"],
      ["reopen_fiscal_period", period.id, "ok"],
    ]);
  });

  it("P3: refuses a period that shares a day with a closed one", async () => {
    await close();
    for (const range of [
      { startsOn: "2026-01-15", endsOn: "2026-02-15" },
      { startsOn: "2026-01-31", endsOn: "2026-01-31" },
      { startsOn: "2025-12-01", endsOn: "2026-03-01" },
    ]) {
      expect(await refusal("close_fiscal_period", range)).toEqual({
        code: "conflict",
        reason: "period_overlap",
      });
    }
    await close({ startsOn: "2026-02-01", endsOn: "2026-02-28" });
    expect(await listed()).toHaveLength(2);
  });

  it("keeps a reopened period, with who reopened it, beside a new close", async () => {
    const period = await close();
    await ok("reopen_fiscal_period", { id: period.id });
    await close();
    expect(await listed()).toMatchObject([
      { closed: true, closedBy: "User", reopenedAt: null },
      {
        id: period.id,
        closed: false,
        closedAt: "2026-07-15T12:00:00.000Z",
        closedBy: "User",
        reopenedAt: "2026-07-15T12:00:00.000Z",
        reopenedBy: "User",
      },
    ]);
  });

  it("refuses a close over a reopened and a closed period, and keeps both", async () => {
    const first = await close();
    await ok("reopen_fiscal_period", { id: first.id });
    await close({ startsOn: "2026-02-01", endsOn: "2026-02-28" });
    expect(
      await refusal("close_fiscal_period", {
        startsOn: "2026-01-01",
        endsOn: "2026-02-28",
      }),
    ).toMatchObject({ reason: "period_overlap" });
    expect(await listed()).toMatchObject([
      { startsOn: "2026-02-01", closed: true },
      { id: first.id, closed: false },
    ]);
  });

  it("refuses an end after today; today itself closes", async () => {
    expect(
      await refusal("close_fiscal_period", {
        startsOn: "2026-07-01",
        endsOn: "2026-07-16",
      }),
    ).toEqual({ code: "invalid_input", reason: "period_future" });
    await close({ startsOn: "2026-07-01", endsOn: "2026-07-15" });
  });

  it("refuses to void a payment dated in the closed period", async () => {
    const made = await ok("create_bill", bill("2026-01-10"));
    await ok("record_payment_bill", {
      id: made.id,
      paidOn: "2026-01-20",
      amount: "62.00",
    });
    const { items } = await ok("search_payments", {});
    const january = (items as Out[]).find((p) => p.paidOn === "2026-01-20")!;
    await close();
    expect(await refusal("void_payment", { id: january.id })).toMatchObject({
      reason: "period_closed",
    });
  });

  it("refuses an end before the start", async () => {
    expect(
      await refusal("close_fiscal_period", {
        startsOn: "2026-02-01",
        endsOn: "2026-01-31",
      }),
    ).toEqual({ code: "invalid_input", reason: "period_range" });
  });

  it("P4: one organisation's period neither blocks nor shows to another", async () => {
    const mine = await close();
    const other = { org: OTHER };
    expect(await listed(other)).toEqual([]);
    await ok("create_bill", bill("2026-01-15"), other);
    expect(
      await refusal("reopen_fiscal_period", { id: mine.id }, other),
    ).toEqual({ code: "not_found", reason: "period_not_found" });
    await close(january, other);
    expect(await listed()).toMatchObject([{ id: mine.id, closed: true }]);
  });

  it("P5: is not offered to the assistant or to MCP", async () => {
    const period = await close();
    for (const channel of ["agent", "mcp"] as const) {
      for (const [name, input] of [
        ["close_fiscal_period", january],
        ["reopen_fiscal_period", { id: period.id }],
      ] as const) {
        expect(await refusal(name, input, { channel }), name).toMatchObject({
          code: "unavailable",
        });
      }
    }
    expect(await listed()).toMatchObject([{ closed: true }]);
  });

  it("lets an owner or admin, never a member or accountant", async () => {
    const period = await close(january, { role: "admin" });
    for (const role of ["member", "accountant"] as const) {
      for (const [name, input] of [
        ["search_fiscal_periods", {}],
        ["close_fiscal_period", january],
        ["reopen_fiscal_period", { id: period.id }],
      ] as const) {
        expect(await refusal(name, input, { role }), name).toMatchObject({
          code: "forbidden",
        });
      }
    }
  });

  it("a double click closes once and reopens once", async () => {
    const closes = await Promise.all([
      run("close_fiscal_period", january),
      run("close_fiscal_period", january),
    ]);
    expect(closes.filter((r) => r.ok)).toHaveLength(1);
    const items = await listed();
    expect(items).toHaveLength(1);

    const input = { id: items[0].id };
    const reopens = await Promise.all([
      run("reopen_fiscal_period", input),
      run("reopen_fiscal_period", input),
    ]);
    expect(reopens.filter((r) => r.ok)).toHaveLength(1);
    expect(await refusal("reopen_fiscal_period", input)).toEqual({
      code: "invalid_state",
      reason: "period_open",
    });
  });
});
