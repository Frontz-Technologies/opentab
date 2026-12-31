/**
 * convert_quote as opentab_app: an accepted quote becomes one draft invoice,
 * a second call answers the first invoice and writes no history, and a draft
 * quote is refused with nothing made.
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
// The rate service: EUR is the base currency and is found.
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
import { and, eq, inArray } from "drizzle-orm";
import {
  activities,
  contacts,
  documents,
  jobOutbox,
  organisations,
  fiscalPeriods,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS, applyTransition } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { convertCapabilities } from "@/lib/capabilities/areas/documents/convert";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const caps = [
  ...KINDS.flatMap((k) =>
    documentKindCapabilities(k, { surfaces: ["web", "agent", "mcp"] }),
  ),
  ...convertCapabilities(["web", "agent", "mcp"]),
];
const execute = createExecutor(
  defineRegistry(documentArea.entities, caps as never),
);

const OTHER = "33333333-3333-4333-8333-333333333333";

let db: Db;
let teardown: () => Promise<void>;
let contact: string;
let otherContact: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  [contact] = (
    await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client A" })
      .returning()
  ).map((r) => r.id);
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other-quote",
      defaultCurrency: "EUR",
    }),
  );
  [otherContact] = (
    await db
      .insert(contacts)
      .values({ orgId: OTHER, displayName: "Foreign client" })
      .returning()
  ).map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => asRole(db as unknown as TestDatabase, "opentab_app"));
afterEach(() => resetRole(db as unknown as TestDatabase));

const run = (name: string, input: unknown, org = ORG) => {
  const base = ctxFor(db);
  return execute(name, input, {
    ...base,
    principal: { ...base.principal, orgId: org },
  });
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
const quote = (over: object = {}) =>
  ok("create_quote", {
    issueDate: "2026-03-10",
    validUntil: "2026-04-10",
    currencyCode: "EUR",
    contactId: contact,
    lines: [
      {
        name: "Work",
        quantity: "1",
        unitPrice: "100",
        taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
      },
    ],
    ...over,
  });

/** send_quote is not ready yet: the quote moves along the map by hand. */
async function accept(q: Out) {
  await inOrg({ orgId: ORG }, async (tx) => {
    for (const action of ["send", "accept"]) {
      await applyTransition(tx as never, {
        orgId: ORG,
        documentId: q.id,
        action,
      });
    }
  });
}

const asOwner = <T>(fn: () => Promise<T>): Promise<T> =>
  resetRole(db as unknown as TestDatabase).then(async () => {
    try {
      return await fn();
    } finally {
      await asRole(db as unknown as TestDatabase, "opentab_app");
    }
  });
const invoiceCount = () =>
  asOwner(
    async () =>
      (
        await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.orgId, ORG), eq(documents.kind, "invoice")))
      ).length,
  );
const rows = (...ids: string[]) =>
  asOwner(() =>
    db
      .select({ id: activities.id })
      .from(activities)
      .where(and(eq(activities.orgId, ORG), inArray(activities.entityId, ids))),
  );

describe("create_quote", () => {
  it("leaves no gap in the numbers after a refused save", async () => {
    const counterOf = (q: Out) => Number(/\d+$/.exec(q.number)?.[0]);
    const first = await quote();
    // Refused by the books, after the number was claimed.
    const error = await refusal("create_quote", {
      issueDate: "2026-03-10",
      validUntil: "2026-04-10",
      currencyCode: "EUR",
      contactId: contact,
      lines: [
        {
          name: "Work",
          quantity: "99999999.9999",
          unitPrice: "9999999999.99",
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    });
    expect(error.issues).toContainEqual({
      path: "reason",
      message: "line_too_large",
    });
    expect(counterOf(await quote())).toBe(counterOf(first) + 1);
  });
});

describe("a quote and a closed period", () => {
  it("is no booking: it is written, accepted and converted, and only issuing the invoice is refused", async () => {
    const at = ctxFor(db, { now: () => new Date("2026-03-20T12:00:00Z") });
    const run = async (name: string, input: unknown) => {
      const r = await execute(name, input, at);
      expect(r.ok, JSON.stringify(r)).toBe(true);
      return (r as { data: Out }).data;
    };
    await asOwner(async () => {
      await db.insert(fiscalPeriods).values({
        orgId: ORG,
        startsOn: "2026-03-01",
        endsOn: "2026-03-20",
        closedAt: new Date("2026-03-20T12:00:00Z"),
      });
    });
    try {
      const q = await quote();
      await run("send_quote", { id: q.id });
      await run("accept_quote", { id: q.id });
      const { invoiceId } = await run("convert_quote", { id: q.id });
      const issued = await execute("issue_invoice", { id: invoiceId }, at);
      expect(issued).toMatchObject({
        ok: false,
        error: {
          issues: expect.arrayContaining([
            { path: "reason", message: "period_closed" },
          ]),
        },
      });
    } finally {
      await asOwner(async () => {
        await db.delete(fiscalPeriods).where(eq(fiscalPeriods.orgId, ORG));
      });
    }
  });
});

describe("convert_quote", () => {
  it("says to make a new quote when the company's currency has changed", async () => {
    const q = await quote({ currencyCode: "USD", exchangeRate: "0.92" });
    await accept(q);
    const setBase = (defaultCurrency: string) =>
      asOwner(async () => {
        await db
          .update(organisations)
          .set({ defaultCurrency })
          .where(eq(organisations.id, ORG));
      });
    await setBase("USD");
    const before = await invoiceCount();
    try {
      const error = await refusal("convert_quote", { id: q.id });
      expect(error.issues).toContainEqual({
        path: "reason",
        message: "quote_rate_outdated",
      });
      expect(await invoiceCount()).toBe(before);
    } finally {
      await setBase("EUR");
    }
  });

  it("dates the invoice with the organisation's day, just after its midnight", async () => {
    const q = await quote();
    await accept(q);
    const base = ctxFor(db, {
      timeZone: "Europe/Athens",
      // 00:30 on 1 January in Athens, still the year before in UTC.
      now: () => new Date("2026-12-31T22:30:00Z"),
    });
    const made = await execute("convert_quote", { id: q.id }, base);
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const { invoiceId } = (made as { data: Out }).data;
    expect((await ok("get_invoice", { id: invoiceId })).issueDate).toBe(
      "2027-01-01",
    );
  });

  it("makes one draft invoice from an accepted quote and marks it converted", async () => {
    const q = await quote();
    await accept(q);
    // The creation of the quote is the one history row that came before.
    expect(await rows(q.id)).toHaveLength(1);
    const invoices = await invoiceCount();
    const made = await ok("convert_quote", { id: q.id });
    expect(made).toMatchObject({ created: true });
    expect(made.invoiceId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(await invoiceCount()).toBe(invoices + 1);
    expect((await ok("get_quote", { id: q.id })).status).toBe("converted");
    const invoice = await ok("get_invoice", { id: made.invoiceId });
    expect(invoice.status).toBe("draft");
    expect(invoice.totals.payableTotal).toBe("124.00");
    // Two rows for the conversion: the quote update and the invoice creation.
    expect(await rows(q.id, made.invoiceId)).toHaveLength(3);
  });

  it("answers the same invoice on a second call and writes no history", async () => {
    const q = await quote();
    await accept(q);
    const invoices = await invoiceCount();
    const first = await ok("convert_quote", { id: q.id });
    const second = await ok("convert_quote", { id: q.id });
    expect(second).toEqual({ invoiceId: first.invoiceId, created: false });
    expect(await invoiceCount()).toBe(invoices + 1);
    expect(await rows(q.id, first.invoiceId)).toHaveLength(3);
  });

  it("refuses a draft quote and makes nothing", async () => {
    const q = await quote();
    const invoices = await invoiceCount();
    const before = await rows(q.id);
    const err = await refusal("convert_quote", { id: q.id });
    expect(err.code).toBe("invalid_state");
    expect(err.message).toContain("draft");
    expect(await invoiceCount()).toBe(invoices);
    expect(await rows(q.id)).toHaveLength(before.length);
  });
});

const why = (e: Awaited<ReturnType<typeof refusal>>) =>
  e.issues?.find((i) => i.path === "reason")?.message;
const quoteRows = () =>
  asOwner(
    async () =>
      (
        await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.orgId, ORG), eq(documents.kind, "quote")))
      ).length,
  );
const outboxRows = () =>
  asOwner(
    async () =>
      (
        await db
          .select({ id: jobOutbox.id })
          .from(jobOutbox)
          .where(eq(jobOutbox.orgId, ORG))
      ).length,
  );
const bigLine = (quantity: string, unitPrice: string) => ({
  name: "Work",
  quantity,
  unitPrice,
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
});

describe("send_quote", () => {
  it("refuses a 0% line without its reason, as issuing an invoice does", async () => {
    const lines = [
      {
        name: "Work",
        quantity: "1",
        unitPrice: "100",
        taxes: [{ taxType: "vat", categoryCode: "E", rate: "0" }],
      },
    ];
    // A draft may wait for its reason.
    const q = await quote({ lines });
    const sent = await refusal("send_quote", { id: q.id });
    expect(sent.issues).toContainEqual({
      path: "reason",
      message: "exemption_reason_required",
    });
    expect(sent.issues).toContainEqual({ path: "line", message: "1" });
    expect((await ok("get_quote", { id: q.id })).status).toBe("draft");

    const invoice = await ok("create_invoice", {
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      contactId: contact,
      lines,
    });
    const issued = await refusal("issue_invoice", { id: invoice.id });
    expect([sent.code, sent.message]).toEqual([issued.code, issued.message]);
  });

  it.each(["create_quote", "create_invoice"] as const)(
    "%s refuses a code outside the list with its reason and line",
    async (name) => {
      const err = await refusal(name, {
        issueDate: "2026-03-10",
        ...(name === "create_quote" && { validUntil: "2026-04-10" }),
        currencyCode: "EUR",
        contactId: contact,
        lines: [
          {
            name: "Work",
            quantity: "1",
            unitPrice: "100",
            taxes: [
              {
                taxType: "vat",
                categoryCode: "E",
                rate: "0",
                exemptionReasonCode: "VATEX-EU-ZZ",
              },
            ],
          },
        ],
      });
      expect(err.issues).toEqual(
        expect.arrayContaining([
          { path: "reason", message: "exemption_reason_unknown" },
          { path: "line", message: "1" },
        ]),
      );
    },
  );

  it("marks the quote sent and queues no delivery", async () => {
    const q = await quote();
    const sent = await ok("send_quote", { id: q.id });
    expect(sent.status).toBe("sent");
    expect(await outboxRows()).toBe(0);
  });

  it("accept on a draft, a second send and reject on an accepted quote are refused with no change", async () => {
    const q = await quote();
    const first = await refusal("accept_quote", { id: q.id });
    expect(first.code).toBe("invalid_state");
    expect((await ok("get_quote", { id: q.id })).status).toBe("draft");
    await ok("send_quote", { id: q.id });
    const second = await refusal("send_quote", { id: q.id });
    expect(second.code).toBe("invalid_state");
    expect((await ok("get_quote", { id: q.id })).status).toBe("sent");
    await ok("accept_quote", { id: q.id });
    const third = await refusal("reject_quote", { id: q.id });
    expect(third.code).toBe("invalid_state");
    expect((await ok("get_quote", { id: q.id })).status).toBe("accepted");
  });

  it("send with a version then accept with the old one is changed_elsewhere; read again it works", async () => {
    const q = await quote();
    const read = await ok("get_quote", { id: q.id });
    await ok("send_quote", { id: q.id, version: read.version });
    const stale = await refusal("accept_quote", {
      id: q.id,
      version: read.version,
    });
    expect(stale.code).toBe("conflict");
    expect(why(stale)).toBe("changed_elsewhere");
    const fresh = await ok("get_quote", { id: q.id });
    const done = await ok("accept_quote", {
      id: q.id,
      version: fresh.version,
    });
    expect(done.status).toBe("accepted");
  });
});

describe("create_quote inputs and isolation", () => {
  it("an attempt used twice gives one document, one number and the replay", async () => {
    const input = {
      issueDate: "2026-03-10",
      validUntil: "2026-04-10",
      currencyCode: "EUR",
      contactId: contact,
      attemptId: "6d0f3a52-6f2b-4b43-9c3e-1d2f4a6b8c41",
      lines: [bigLine("1", "100")],
    };
    const before = await quoteRows();
    const one = await ok("create_quote", input);
    const two = await ok("create_quote", input);
    expect(await quoteRows()).toBe(before + 1);
    expect([one.replayed, two.replayed]).toEqual([false, true]);
    expect(two.id).toBe(one.id);
    expect(two.number).toBe(one.number);
  });

  it("a draft sent again with another date and price keeps its number and takes both", async () => {
    const input = {
      issueDate: "2026-03-10",
      validUntil: "2026-04-10",
      currencyCode: "EUR",
      contactId: contact,
      attemptId: "7e1a4b63-7a3c-4c54-8d4f-2e3a7b8c9d52",
      lines: [bigLine("1", "100")],
    };
    const before = await quoteRows();
    const one = await ok("create_quote", input);
    const two = await ok("create_quote", {
      ...input,
      validUntil: "2026-05-10",
      lines: [bigLine("1", "200")],
    });
    expect(await quoteRows()).toBe(before + 1);
    expect([two.id, two.number]).toEqual([one.id, one.number]);
    expect(two.validUntil).toBe("2026-05-10");
    expect(two.totals.payableTotal).not.toBe(one.totals.payableTotal);
  });

  it("a line whose net does not fit is refused with line_too_large and stores nothing", async () => {
    const before = await quoteRows();
    const err = await refusal("create_quote", {
      issueDate: "2026-03-10",
      validUntil: "2026-04-10",
      currencyCode: "EUR",
      contactId: contact,
      lines: [bigLine("99999999.9999", "9999999999.99")],
    });
    expect(err.code).toBe("invalid_input");
    expect(why(err)).toBe("line_too_large");
    expect(await quoteRows()).toBe(before);
  });

  it("lines that fit but whose sum does not are refused with total_too_large", async () => {
    const lines = [bigLine("1", "9000000000"), bigLine("1", "9000000000")];
    const err = await refusal("create_quote", {
      issueDate: "2026-03-10",
      validUntil: "2026-04-10",
      currencyCode: "EUR",
      contactId: contact,
      lines,
    });
    expect(why(err)).toBe("total_too_large");
  });

  it("99999999.9999 at 1.00 with 24% is stored as 100000000.00, 24000000.00, 124000000.00", async () => {
    const made = await quote({ lines: [bigLine("99999999.9999", "1.00")] });
    expect(made.totals).toMatchObject({
      lineNetTotal: "100000000.00",
      vatTotal: "24000000.00",
      payableTotal: "124000000.00",
    });
  });

  it("another organisation finds no trace of the quote and has its own QTE-0001", async () => {
    const q = await quote();
    for (const name of ["get_quote", "send_quote", "convert_quote"]) {
      const err = await refusal(name, { id: q.id }, OTHER);
      expect(err.code, name).toBe("not_found");
    }
    const theirs = await ok(
      "create_quote",
      {
        issueDate: "2026-03-10",
        validUntil: "2026-04-10",
        currencyCode: "EUR",
        contactId: otherContact,
        lines: [bigLine("1", "100")],
      },
      OTHER,
    );
    expect(theirs.number).toBe("QTE-0001");
  });

  it("validUntil before issueDate is refused with valid_until_before_issue", async () => {
    const before = await quoteRows();
    const err = await refusal("create_quote", {
      issueDate: "2026-03-10",
      validUntil: "2026-03-09",
      currencyCode: "EUR",
      contactId: contact,
      lines: [bigLine("1", "100")],
    });
    expect(err.code).toBe("invalid_input");
    expect(why(err)).toBe("valid_until_before_issue");
    expect(await quoteRows()).toBe(before);
  });
});
