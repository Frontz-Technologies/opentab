/**
 * The purchase capabilities (bill, supplier credit) as opentab_app with two
 * organisations: payment with `paidOn`, recorded amounts, the amount lock,
 * void with its payment, credits, the contact's country. Every figure is
 * worked out by hand: net 50.00 at 24% is VAT 12.00, payable 62.00.
 */
import { randomUUID } from "node:crypto";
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
// The rate service: USD is found, GBP is not.
vi.mock("@/lib/fx", () => ({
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
  activities,
  contacts,
  documentLinks,
  documents,
  expenseCategories,
  fiscalPeriods,
  inboundDocuments,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  organisations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  KINDS,
  recordPayment,
  type NewDocument,
} from "@/lib/books";
import { billFormSchema, type BillFormValues } from "@/lib/entities";
import { billFormAmounts, toBillChanges } from "@/lib/invoicing";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { contactArea } from "@/lib/capabilities/areas/contact";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const SURFACES = ["web", "agent", "mcp"] as const;
const execute = createExecutor(
  defineRegistry([...documentArea.entities, ...contactArea.entities], [
    ...KINDS.flatMap((k) =>
      documentKindCapabilities(k, { surfaces: SURFACES }),
    ),
    ...paymentCapabilities({ surfaces: SURFACES }),
    ...contactArea.capabilities,
  ] as never),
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
      { orgId: ORG, displayName: "No country", company: "No country" },
      { orgId: OTHER, displayName: "Other org supplier" },
    ])
    .returning();
  [c.a, c.b, c.nocountry, c.other] = made.map((r) => r.id);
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
        nextActions?: string[];
      };
    }
  ).error;
}
const why = (e: Awaited<ReturnType<typeof refusal>>) =>
  e.issues?.find((i) => i.path === "reason")?.message;
const detail = (e: Awaited<ReturnType<typeof refusal>>, path: string) =>
  e.issues?.find((i) => i.path === path)?.message;

const vatLine = (price: string) => ({
  name: "Goods",
  quantity: "1",
  unitPrice: price,
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
});
const bill = (over: object = {}) => ({
  issueDate: "2026-03-10",
  currencyCode: "EUR",
  counterpartyName: "Supplier SA",
  lines: [vatLine("50")],
  ...over,
});
const get = (id: string, kind = "bill", org = ORG) =>
  ok(`get_${kind}`, { id }, org);
const activePayments = (documentId?: string) =>
  asOwner(async () => {
    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.orgId, ORG))
      .orderBy(asc(payments.createdAt), asc(payments.id));
    const alloc = await db.query.paymentAllocations.findMany();
    return rows.filter(
      (p) =>
        !documentId ||
        alloc.some((a) => a.paymentId === p.id && a.documentId === documentId),
    );
  });
const stored = (id: string) =>
  asOwner(async () => {
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    return row;
  });
const countDocs = () =>
  asOwner(
    async () =>
      (await db.select().from(documents).where(eq(documents.orgId, ORG)))
        .length,
  );

describe("create_bill", () => {
  it("T-15 with paidOn: one payment out of 62.00, open 0.00, paidOn on get", async () => {
    const made = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    expect(made.totals.payableTotal).toBe("62.00");
    expect(made.openBalance).toBe("0.00");
    expect(made.paidOn).toBe("2026-03-12");
    const [p, ...rest] = await activePayments(made.id);
    expect(rest).toHaveLength(0);
    expect([p.direction, p.amount, p.paidOn]).toEqual([
      "out",
      "62.00",
      "2026-03-12",
    ]);
  });

  it("without paidOn the bill is open and paidOn is null; an empty paidOn is no payment", async () => {
    const made = await ok("create_bill", bill({ paidOn: null }));
    expect(made.paidOn).toBeNull();
    expect(made.openBalance).toBe("62.00");
    expect(await activePayments(made.id)).toHaveLength(0);
  });

  it("the same attempt twice gives one bill and one payment", async () => {
    const attemptId = "5a1e3c1e-7c53-4f0e-9d0e-0b1d6f3a9c11";
    const input = bill({ paidOn: "2026-03-12", attemptId });
    const first = await ok("create_bill", input);
    const second = await ok("create_bill", input);
    expect([first.replayed, second.replayed]).toEqual([false, true]);
    expect(second.id).toBe(first.id);
    expect(await activePayments(first.id)).toHaveLength(1);
  });

  it("T-17 a paidOn in a closed period refuses the call and leaves no bill", async () => {
    await asOwner(() =>
      db
        .insert(fiscalPeriods)
        .values({
          orgId: ORG,
          startsOn: "2026-09-01",
          endsOn: "2026-09-30",
          closedAt: new Date(),
        })
        .then(() => undefined),
    );
    const before = await countDocs();
    const e = await refusal(
      "create_bill",
      bill({ issueDate: "2026-10-01", paidOn: "2026-09-15" }),
    );
    expect(why(e)).toBe("period_closed");
    expect(await countDocs()).toBe(before);
  });

  it("a bill in a currency with no known rate is refused with paidOn too: no bill, no payment", async () => {
    const before = await countDocs();
    const payments0 = (await activePayments()).length;
    const e = await refusal(
      "create_bill",
      bill({ currencyCode: "GBP", paidOn: "2026-03-12" }),
    );
    expect(e.message).not.toMatch(/violates|constraint|sql/i);
    expect(await countDocs()).toBe(before);
    expect((await activePayments()).length).toBe(payments0);
  });

  it("an unreal paidOn is refused as input, nothing saved", async () => {
    const before = await countDocs();
    const e = await refusal("create_bill", bill({ paidOn: "2026-02-30" }));
    expect(e.code).toBe("invalid_input");
    expect(await countDocs()).toBe(before);
  });

  it("T-22 no supplier, '' and ' ' are refused without paidOn; with paidOn the bill is saved with a notice; a name alone passes", async () => {
    const before = await countDocs();
    for (const name of [undefined, "", " "]) {
      const e = await refusal("create_bill", {
        ...bill(),
        counterpartyName: name,
      });
      expect(e.code === "invalid_input", name).toBe(true);
    }
    expect(await countDocs()).toBe(before);
    const paid = await ok(
      "create_bill",
      bill({ counterpartyName: " ", paidOn: "2026-03-12" }),
    );
    expect(paid.notices).toContain("supplier_missing");
    const named = await ok("create_bill", bill({ counterpartyName: "Joe" }));
    expect(named.notices).not.toContain("supplier_missing");
  });

  it("T-18 recorded: net 100.00, VAT 23.99 stay 123.99; notes change and a sent-back get keep it; computed would give 124.00", async () => {
    const line = {
      name: "Goods",
      quantity: "1",
      unitPrice: "100",
      netAmount: "100.00",
      taxes: [
        {
          taxType: "vat",
          categoryCode: "S",
          rate: "24",
          baseAmount: "100.00",
          amount: "23.99",
        },
      ],
    };
    const made = await ok(
      "create_bill",
      bill({ amountsMode: "recorded", lines: [line] }),
    );
    expect(made.amountsMode).toBe("recorded");
    expect(made.totals.payableTotal).toBe("123.99");
    const noted = await ok("update_bill", {
      id: made.id,
      notes: "Rent of March",
      version: made.version,
    });
    expect(noted.totals.payableTotal).toBe("123.99");
    expect(noted.amountsMode).toBe("recorded");
    const sentBack = await ok("update_bill", {
      id: made.id,
      lines: noted.lines,
      version: noted.version,
    });
    expect(sentBack.totals.payableTotal).toBe("123.99");
    expect(sentBack.lines.map((l: Out) => l.netAmount)).toEqual(["100.00"]);
    const computed = await ok("create_bill", bill({ lines: [{ ...line }] }));
    expect(computed.totals.payableTotal).toBe("124.00");
  });

  it("recorded without every stated amount is refused, nothing saved", async () => {
    const before = await countDocs();
    const e = await refusal(
      "create_bill",
      bill({ amountsMode: "recorded", lines: [vatLine("100")] }),
    );
    expect(why(e)).toBe("recorded_amounts");
    expect(await countDocs()).toBe(before);
  });

  it("rent 500.00 with stamp duty 18.00 is payable 518.00", async () => {
    const made = await ok(
      "create_bill",
      bill({
        lines: [
          {
            name: "Rent",
            quantity: "1",
            unitPrice: "500",
            taxes: [
              {
                taxType: "stamp_duty",
                categoryCode: null,
                rate: null,
                amount: "18.00",
              },
            ],
          },
        ],
      }),
    );
    expect(made.totals.payableTotal).toBe("518.00");
  });

  it("T-23 a category of another organisation or an unknown id is refused without database text; none saves with null", async () => {
    const [mine, theirs] = await asOwner(() =>
      db
        .insert(expenseCategories)
        .values([
          { orgId: ORG, groupCode: "other", code: "office", name: "Office" },
          { orgId: OTHER, groupCode: "other", code: "theirs", name: "Theirs" },
        ])
        .returning(),
    );
    const good = await ok("create_bill", bill({ categoryId: mine.id }));
    expect(good.categoryName).toBe("Office");
    for (const categoryId of [
      theirs.id,
      "44444444-4444-4444-8444-444444444444",
    ]) {
      const e = await refusal("create_bill", bill({ categoryId }));
      expect(e.message).not.toMatch(/violates|constraint|insert|sql/i);
    }
    const none = await ok("create_bill", bill({ categoryId: null }));
    expect(none.categoryId).toBeNull();
  });

  it("another organisation's contact is not found", async () => {
    const e = await refusal(
      "create_bill",
      bill({ counterpartyName: undefined, contactId: c.other }),
    );
    expect(e.message).not.toMatch(/violates|constraint|insert|sql/i);
  });
});

describe("update_bill", () => {
  it("T-15 a total of 74.40 with the same paidOn voids the first payment and records 74.40; the same call again records nothing", async () => {
    const made = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const first = await ok("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
      paidOn: "2026-03-12",
      version: made.version,
    });
    expect(first.totals.payableTotal).toBe("74.40");
    expect(first.openBalance).toBe("0.00");
    const all = await activePayments(made.id);
    expect(all.map((p) => [p.amount, p.voidedAt !== null])).toEqual([
      ["62.00", true],
      ["74.40", false],
    ]);
    const again = await ok("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
      paidOn: "2026-03-12",
      version: first.version,
    });
    expect(again.paidOn).toBe("2026-03-12");
    expect(await activePayments(made.id)).toHaveLength(2);
  });

  it("an automatic payment follows the total, and the history of the save says from what to what", async () => {
    const made = await asOwner(() =>
      createBill(db, {
        document: {
          orgId: ORG,
          kind: "bill",
          origin: "integration",
          integration: "mydata",
          counterpartyName: "Supplier",
          issueDate: "2026-03-12",
          currencyCode: "EUR",
          content: {
            mode: "computed",
            lines: [
              { name: "Rent", quantity: "1", unitPrice: "62", taxes: [] },
            ],
          },
        },
        paid: { origin: "record" },
      }),
    );
    const saved = await ok("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
    });
    expect(saved.openBalance).toBe("0.00");
    expect((await activePayments(made.id)).map((p) => p.amount)).toEqual([
      "74.40",
    ]);
    const history = await asOwner(async () =>
      db
        .select({ payload: activities.payload })
        .from(activities)
        .where(eq(activities.entityId, made.id)),
    );
    expect(history.map((a) => a.payload?.paymentAmount)).toContainEqual({
      from: "62.00",
      to: "74.40",
    });
  });

  it("T-16 a total of 49.60 without paidOn is refused with minimum 62.00; paidOn null voids the payment; two payments of 31.00 are several_payments", async () => {
    const made = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const e = await refusal("update_bill", {
      id: made.id,
      lines: [vatLine("40")],
    });
    expect(why(e)).toBe("total_below_committed");
    expect(detail(e, "minimum")).toBe("62.00");
    const cleared = await ok("update_bill", { id: made.id, paidOn: null });
    expect(cleared.openBalance).toBe("62.00");
    expect(cleared.paidOn).toBeNull();
    // Two payments of 31.00 on another bill.
    const two = await ok("create_bill", bill());
    for (const d of ["2026-03-11", "2026-03-12"]) {
      await ok("record_payment_bill", {
        id: two.id,
        paidOn: d,
        amount: "31.00",
      });
    }
    const several = await refusal("update_bill", {
      id: two.id,
      paidOn: "2026-03-13",
    });
    expect(why(several)).toBe("several_payments");
    expect((await get(two.id)).paidOn).toBeNull();
  });

  it("a bill paid in parts, or by a payment shared with another bill, shows paidOn null and goes back as it is", async () => {
    const part = await ok("create_bill", bill());
    await ok("record_payment_bill", {
      id: part.id,
      paidOn: "2026-03-11",
      amount: "31.00",
    });
    const a = await ok("create_bill", bill());
    const b = await ok("create_bill", bill());
    await asOwner(() =>
      recordPayment(db as unknown as Db, {
        orgId: ORG,
        direction: "out",
        paidOn: "2026-03-11",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [
          { documentId: a.id, amount: "62.00" },
          { documentId: b.id, amount: "62.00" },
        ],
      }).then(() => undefined),
    );
    for (const [id, amount] of [
      [part.id, "31.00"],
      [a.id, "62.00"],
    ]) {
      const got = await ok("get_bill", { id });
      expect(got.paidOn).toBeNull();
      const saved = await ok("update_bill", {
        id,
        notes: "x",
        paidOn: got.paidOn,
        version: got.version,
      });
      expect(saved.payments).toMatchObject([{ amount, voidedAt: null }]);
    }
  });

  it("T-17 a bill in a closed period can be paid in an open one", async () => {
    const made = await ok("create_bill", bill({ issueDate: "2026-11-05" }));
    await asOwner(() =>
      db
        .insert(fiscalPeriods)
        .values({
          orgId: ORG,
          startsOn: "2026-11-01",
          endsOn: "2026-11-30",
          closedAt: new Date(),
        })
        .then(() => undefined),
    );
    const paid = await ok("update_bill", {
      id: made.id,
      paidOn: "2026-12-02",
    });
    expect(paid.openBalance).toBe("0.00");
  });

  it("a save that changes only the notes leaves a payment set up by hand alone (payer, rate), and several saves in a row pass with the current version", async () => {
    const made = await ok("create_bill", {
      ...bill({ currencyCode: "USD", counterpartyName: undefined }),
      contactId: c.a,
    });
    expect(made.exchangeRate).toBe("0.92000000");
    const pay = await ok("record_payment_bill", {
      id: made.id,
      paidOn: "2026-03-12",
      amount: "62.00",
      exchangeRate: "0.95",
      contactId: c.b,
    });
    const before = (await activePayments(made.id))[0];
    let v = pay.version as string;
    for (const notes of ["one", "two", "three"]) {
      const r = await ok("update_bill", { id: made.id, notes, version: v });
      v = r.version;
      expect(r.notes).toBe(notes);
    }
    const afterNotes = await activePayments(made.id);
    expect(afterNotes).toHaveLength(1);
    expect(afterNotes[0].id).toBe(before.id);
    // A new day: the payment is made again with the payer and the rate it had.
    const moved = await ok("update_bill", {
      id: made.id,
      paidOn: "2026-03-20",
      version: v,
    });
    expect(moved.paidOn).toBe("2026-03-20");
    const live = (await activePayments(made.id)).filter((p) => !p.voidedAt);
    expect(live).toHaveLength(1);
    expect(live[0].exchangeRate).toBe("0.95000000");
    expect(live[0].contactId).toBe(c.b);
  });

  it("a payment is paid again to the bill's new supplier when this edit moved it", async () => {
    const made = await ok("create_bill", {
      ...bill({ counterpartyName: undefined, paidOn: "2026-03-12" }),
      contactId: c.a,
    });
    const moved = await ok("update_bill", {
      id: made.id,
      contactId: c.b,
      paidOn: "2026-03-13",
    });
    expect(moved.contactId).toBe(c.b);
    const live = (await activePayments(made.id)).filter((p) => !p.voidedAt);
    expect(live.map((p) => p.contactId)).toEqual([c.b]);
  });

  it("T-22 the supplier of an unpaid bill cannot be removed; of a paid one it can", async () => {
    const open = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.a,
    });
    const e = await refusal("update_bill", {
      id: open.id,
      contactId: null,
    });
    expect(why(e)).toBe("supplier_required");
    expect((await get(open.id)).contactId).toBe(c.a);
    const paid = await ok("create_bill", {
      ...bill({ counterpartyName: undefined, paidOn: "2026-03-12" }),
      contactId: c.a,
    });
    const cleared = await ok("update_bill", { id: paid.id, contactId: null });
    expect(cleared.notices).toContain("supplier_missing");
    // Taking the payment back stays possible: the bill then asks for a supplier.
    const unpaid = await ok("update_bill", { id: paid.id, paidOn: null });
    expect(unpaid.openBalance).toBe("62.00");
    expect(unpaid.notices).toContain("supplier_missing");
    const noted = await ok("update_bill", { id: paid.id, notes: "n" });
    expect(noted.notes).toBe("n");
  });

  it("an undone payment leaves a bill without a supplier that can still be edited", async () => {
    const made = await ok(
      "create_bill",
      bill({ counterpartyName: undefined, paidOn: "2026-03-12" }),
    );
    const [payment] = await activePayments(made.id);
    await ok("void_payment", { id: payment.id });
    const saved = await ok("update_bill", { id: made.id, notes: "n" });
    expect(saved.openBalance).toBe("62.00");
  });

  /** The form as it opens on a stored bill. */
  const formOf = (view: Out): BillFormValues => ({
    contactId: view.contactId,
    supplierName: view.counterpartyName ?? "",
    supplierTaxId: view.counterpartyTaxId ?? "",
    number: view.number ?? "",
    issueDate: view.issueDate,
    currencyCode: view.currencyCode,
    pricesIncludeTax: view.pricesIncludeTax,
    categoryId: view.categoryId,
    notes: view.notes ?? "",
    internalNotes: view.internalNotes ?? "",
    paidOn: view.paidOn,
    attemptId: randomUUID(),
    ...billFormAmounts(view.lines, view.amountsMode),
  });
  const save = async (
    id: string,
    change: (form: BillFormValues) => BillFormValues,
  ) => {
    const opened = formOf(await get(id));
    const form = billFormSchema.parse(change(opened));
    const changes = toBillChanges(form, opened, "EUR");
    return ok("update_bill", { id, ...changes });
  };
  const booked = (content: NewDocument["content"]) =>
    asOwner(() =>
      createBill(db, {
        document: {
          orgId: ORG,
          kind: "bill",
          origin: "integration",
          integration: "mydata",
          counterpartyName: "Supplier",
          issueDate: "2026-03-12",
          currencyCode: "EUR",
          content,
        },
        paid: { origin: "record" },
      }),
    );

  it("B65: the amounts of a recorded bill are corrected as typed, and the payment follows", async () => {
    const made = await booked({
      mode: "recorded",
      lines: [
        {
          name: "Goods",
          quantity: "1",
          unitPrice: "100",
          netAmount: "100.00",
          taxes: [
            {
              taxType: "vat",
              categoryCode: "S",
              rate: "24",
              baseAmount: "100.00",
              amount: "24.00",
            },
          ],
        },
      ],
    });
    const saved = await save(made.id, (f) => ({
      ...f,
      lines: [{ ...f.lines[0], netAmount: "92.00", vatAmount: "22.00" }],
      totalAsPrinted: "114.00",
    }));
    expect(saved.amountsMode).toBe("recorded");
    expect(saved.totals.payableTotal).toBe("114.00");
    expect(saved.openBalance).toBe("0.00");
    expect((await activePayments(made.id)).map((p) => p.amount)).toEqual([
      "114.00",
    ]);
  });

  it("an edit of a line keeps the withheld tax and the fee of the bill", async () => {
    const made = await booked({
      mode: "computed",
      lines: [
        {
          name: "Work",
          quantity: "1",
          unitPrice: "1000",
          taxes: [
            { taxType: "vat", categoryCode: "S", rate: "24" },
            { taxType: "withholding", categoryCode: "A", rate: "20" },
          ],
        },
      ],
      documentTaxes: [{ taxType: "fee", categoryCode: "A", amount: "5.00" }],
    });
    const saved = await save(made.id, (f) => ({
      ...f,
      lines: [{ ...f.lines[0], unitPrice: "1100" }],
    }));
    // 1100.00 + 264.00 VAT - 220.00 withheld at 20% + 5.00 fee.
    expect(saved.totals.payableTotal).toBe("1149.00");
    expect(saved.openBalance).toBe("0.00");
  });

  it("a bill moved to another supplier shows the party fields of a bill made for that supplier", async () => {
    const moved = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.a,
    });
    const fresh = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.b,
    });
    const after = await ok("update_bill", { id: moved.id, contactId: c.b });
    const party = (d: Out) => ({
      contactId: d.contactId,
      contactName: d.contactName,
      counterpartyName: d.counterpartyName,
      counterpartyTaxId: d.counterpartyTaxId,
      counterpartyCountry: d.counterpartyCountry,
      contactPreview: d.contactPreview,
      notices: d.notices,
    });
    expect(party(after)).toEqual(party(fresh));
  });

  it("T-21 total changed on a bill with a linked record is amount_locked and nothing is written; VAT split or category changes save; a hand-entered link does not lock", async () => {
    const made = await ok("create_bill", bill());
    const link = await asOwner(async () => {
      const [row] = await db
        .insert(inboundDocuments)
        .values({
          orgId: ORG,
          countryCode: "GR",
          kind: "invoice",
          direction: "purchase",
          documentId: made.id,
          status: INBOUND_DOCUMENT_STATUS.MATCHED,
        })
        .returning();
      return row;
    });
    const before = await stored(made.id);
    const e = await refusal("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
    });
    expect(why(e)).toBe("amount_locked");
    expect(e.code).toBe("invalid_state");
    const after = await stored(made.id);
    expect([after.payableTotal, after.updatedAt]).toEqual([
      before.payableTotal,
      before.updatedAt,
    ]);
    const [cat] = await asOwner(() =>
      db
        .insert(expenseCategories)
        .values({
          orgId: ORG,
          groupCode: "other",
          code: "locked",
          name: "Locked cat",
        })
        .returning(),
    );
    const split = await ok("update_bill", {
      id: made.id,
      categoryId: cat.id,
      lines: [
        { ...vatLine("25"), name: "Half" },
        { ...vatLine("25"), name: "Half" },
      ],
    });
    expect(split.totals.payableTotal).toBe("62.00");
    expect(split.categoryName).toBe("Locked cat");
    // The same link typed by hand does not lock.
    await asOwner(() =>
      db
        .update(inboundDocuments)
        .set({ linkMethod: INBOUND_DOCUMENT_LINK_METHOD.ENTERED })
        .where(eq(inboundDocuments.id, link.id)),
    );
    const free = await ok("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
    });
    expect(free.totals.payableTotal).toBe("74.40");
  });

  it("B65 the total of a bill read from a mailed file can be corrected", async () => {
    const made = await ok("create_bill", bill());
    await asOwner(() =>
      db.insert(inboundDocuments).values({
        orgId: ORG,
        countryCode: "GR",
        kind: "invoice",
        direction: "purchase",
        source: INBOUND_DOCUMENT_SOURCE.MAILBOX,
        documentId: made.id,
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        linkMethod: INBOUND_DOCUMENT_LINK_METHOD.NEW,
      }),
    );
    const out = await ok("update_bill", {
      id: made.id,
      lines: [vatLine("60")],
    });
    expect(out.totals.payableTotal).toBe("74.40");
  });

  it("a currency change on a locked bill is amount_locked too", async () => {
    const made = await ok("create_bill", bill());
    await asOwner(() =>
      db
        .insert(inboundDocuments)
        .values({
          orgId: ORG,
          countryCode: "GR",
          kind: "invoice",
          direction: "purchase",
          documentId: made.id,
          status: INBOUND_DOCUMENT_STATUS.MATCHED,
        })
        .then(() => undefined),
    );
    const e = await refusal("update_bill", {
      id: made.id,
      currencyCode: "USD",
    });
    expect(why(e)).toBe("amount_locked");
    expect((await get(made.id)).currencyCode).toBe("EUR");
  });

  it("an old version is refused as changed elsewhere and moves no payment; another organisation's bill is not found", async () => {
    const made = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    await ok("update_bill", { id: made.id, notes: "first" });
    const e = await refusal("update_bill", {
      id: made.id,
      paidOn: "2026-03-20",
      version: made.version,
    });
    expect(e.code).toBe("conflict");
    expect((await get(made.id)).paidOn).toBe("2026-03-12");
    expect(await activePayments(made.id)).toHaveLength(1);
    const foreign = await refusal(
      "update_bill",
      { id: made.id, paidOn: null },
      OTHER,
    );
    expect(foreign.code).toBe("not_found");
    expect((await get(made.id)).paidOn).toBe("2026-03-12");
  });

  it("a round trip of get leaves the bill as it was", async () => {
    const made = await ok(
      "create_bill",
      bill({
        paidOn: "2026-03-12",
        notes: "Ünïcode Γειά σας ΆΈΉ\nsecond line",
        lines: [
          {
            ...vatLine("50"),
            description: "Line one\nline two  ",
          },
        ],
      }),
    );
    const back = await ok("update_bill", {
      id: made.id,
      lines: made.lines,
      notes: made.notes,
      paidOn: made.paidOn,
      version: made.version,
    });
    expect(back.notes).toBe(made.notes);
    // Line ids are made again when the lines are written.
    const bare = (lines: Out[]) => lines.map(({ id: _id, ...l }) => l);
    expect(bare(back.lines)).toEqual(bare(made.lines));
    expect(back.totals).toEqual(made.totals);
    expect(await activePayments(made.id)).toHaveLength(1);
  });
});

describe("void_bill", () => {
  const linkedSource = (documentId: string) =>
    asOwner(async () => {
      const [row] = await db
        .insert(inboundDocuments)
        .values({
          orgId: ORG,
          countryCode: "GR",
          kind: "invoice",
          direction: "purchase",
          documentId,
          status: INBOUND_DOCUMENT_STATUS.MATCHED,
        })
        .returning();
      return row;
    });

  it("T-20 a paid bill without withPayment is refused and names void_payment; with it the payment and the bill are void and the linked record is ignored as user_deleted", async () => {
    const made = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    const link = await linkedSource(made.id);
    const e = await refusal("void_bill", { id: made.id });
    expect(e.nextActions).toContain("void_payment");
    expect((await get(made.id)).status).toBe("booked");
    const voided = await ok("void_bill", {
      id: made.id,
      withPayment: true,
      reason: "Entered twice",
    });
    expect(voided.status).toBe("void");
    expect(voided.voidReason).toBe("Entered twice");
    expect((await activePayments(made.id)).every((p) => p.voidedAt)).toBe(true);
    const [after] = await asOwner(() =>
      db
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, link.id)),
    );
    expect([after.status, after.ignoreReason]).toEqual([
      INBOUND_DOCUMENT_STATUS.IGNORED,
      "user_deleted",
    ]);
  });

  it("an unpaid bill is voided with or without withPayment; an old version refuses and moves no payment", async () => {
    const open = await ok("create_bill", bill());
    expect((await ok("void_bill", { id: open.id })).status).toBe("void");
    const paid = await ok("create_bill", bill({ paidOn: "2026-03-12" }));
    await ok("update_bill", { id: paid.id, notes: "x" });
    const e = await refusal("void_bill", {
      id: paid.id,
      withPayment: true,
      version: paid.version,
    });
    expect(e.code).toBe("conflict");
    expect((await get(paid.id)).status).toBe("booked");
    expect(
      (await activePayments(paid.id)).filter((p) => !p.voidedAt),
    ).toHaveLength(1);
  });

  it("several payments refuse void with payment, nothing changes; another organisation's bill is not found", async () => {
    const two = await ok("create_bill", bill());
    for (const d of ["2026-03-11", "2026-03-12"]) {
      await ok("record_payment_bill", {
        id: two.id,
        paidOn: d,
        amount: "31.00",
      });
    }
    const e = await refusal("void_bill", { id: two.id, withPayment: true });
    expect(why(e)).toBe("several_payments");
    expect((await get(two.id)).status).toBe("booked");
    const foreign = await refusal(
      "void_bill",
      { id: two.id, withPayment: true },
      OTHER,
    );
    expect(foreign.code).toBe("not_found");
  });
});

describe("supplier_credit", () => {
  const credit = (price: string, credits: unknown, over: object = {}) => ({
    ...bill({ lines: [{ ...vatLine(price), taxes: [] }] }),
    reason: "return",
    credits,
    ...over,
  });

  it("T-19 a credit of 24.80 on the bill leaves 37.20 open; 62.00 is taken, 62.01 refused", async () => {
    const b = await ok("create_bill", bill());
    const small = await ok(
      "create_supplier_credit",
      credit("24.80", [{ documentId: b.id, amount: "24.80" }]),
    );
    expect(small.totals.payableTotal).toBe("24.80");
    expect((await get(b.id)).openBalance).toBe("37.20");
    const b2 = await ok("create_bill", bill());
    const whole = await ok(
      "create_supplier_credit",
      credit("62.00", [{ documentId: b2.id, amount: "62.00" }]),
    );
    expect(whole.links[0].amount).toBe("62.00");
    // A typed credit has no tolerance.
    const b3 = await ok("create_bill", bill());
    const before = await countDocs();
    const over = await refusal(
      "create_supplier_credit",
      credit("62.01", [{ documentId: b3.id }]),
    );
    expect(why(over)).toBe("over_credit");
    expect(await countDocs()).toBe(before);
    expect((await get(b3.id)).openBalance).toBe("62.00");
  });

  it("a typed credit over the bill, or to another organisation's bill or a void bill, is refused and saves nothing", async () => {
    const b = await ok("create_bill", bill());
    const before = await countDocs();
    const over = await refusal(
      "create_supplier_credit",
      credit("70", [{ documentId: b.id, amount: "70.00" }]),
    );
    expect(why(over)).toBe("over_credit");
    expect(over.issues).toContainEqual({ path: "remaining", message: "62.00" });
    expect((await get(b.id)).openBalance).toBe("62.00");
    const voided = await ok("create_bill", bill());
    await ok("void_bill", { id: voided.id });
    const e = await refusal(
      "create_supplier_credit",
      credit("10", [{ documentId: voided.id, amount: "10.00" }]),
    );
    expect(e.code).toBe("invalid_state");
    const foreignBill = await ok("create_bill", bill(), OTHER);
    const f = await refusal(
      "create_supplier_credit",
      credit("10", [{ documentId: foreignBill.id, amount: "10.00" }]),
    );
    expect(f.message).not.toMatch(/violates|constraint|sql/i);
    expect(await countDocs()).toBe(before + 1);
  });

  it("update replaces the links; a save of the notes alone keeps them; the reason is one of the allowed words", async () => {
    const a = await ok("create_bill", bill());
    const b = await ok("create_bill", bill());
    const made = await ok(
      "create_supplier_credit",
      credit("20", [{ documentId: a.id, amount: "20.00" }]),
    );
    const noted = await ok("update_supplier_credit", {
      id: made.id,
      notes: "only a note",
      version: made.version,
    });
    expect(noted.links.map((l: Out) => l.documentId)).toEqual([a.id]);
    const moved = await ok("update_supplier_credit", {
      id: made.id,
      credits: [{ documentId: b.id, amount: "20.00" }],
      version: noted.version,
    });
    expect(moved.links.map((l: Out) => l.documentId)).toEqual([b.id]);
    expect((await get(a.id)).openBalance).toBe("62.00");
    expect((await get(b.id)).openBalance).toBe("42.00");
    const e = await refusal("update_supplier_credit", {
      id: made.id,
      reason: "whatever",
    });
    expect(e.code).toBe("invalid_input");
    const rows = await asOwner(() =>
      db
        .select()
        .from(documentLinks)
        .where(
          and(
            eq(documentLinks.orgId, ORG),
            eq(documentLinks.fromDocumentId, made.id),
          ),
        ),
    );
    expect(rows).toHaveLength(1);
  });

  it("a linked record locks the total of a supplier credit too; void ignores it as user_deleted", async () => {
    const made = await ok("create_supplier_credit", credit("20", []));
    const link = await asOwner(async () => {
      const [row] = await db
        .insert(inboundDocuments)
        .values({
          orgId: ORG,
          countryCode: "GR",
          kind: "credit_note",
          direction: "purchase",
          documentId: made.id,
          status: INBOUND_DOCUMENT_STATUS.MATCHED,
        })
        .returning();
      return row;
    });
    const e = await refusal("update_supplier_credit", {
      id: made.id,
      lines: [{ ...vatLine("30"), taxes: [] }],
    });
    expect(why(e)).toBe("amount_locked");
    await ok("void_supplier_credit", { id: made.id });
    const [after] = await asOwner(() =>
      db
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, link.id)),
    );
    expect(after.ignoreReason).toBe("user_deleted");
  });
});

describe("update_contact country follows the bills", () => {
  it("T-22 a country corrected from none to DE moves the bill that states none; a bill that states FR stays FR; another contact's bill and another organisation are untouched", async () => {
    const own = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.nocountry,
    });
    const states = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.nocountry,
      counterpartyCountry: "FR",
      counterpartyTaxId: "FR12345678901",
    });
    const stranger = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.a,
    });
    expect(own.counterpartyCountry).toBeNull();
    const done = await run("update_contact", {
      id: c.nocountry,
      countryCode: "DE",
    });
    expect(done.ok, JSON.stringify(done)).toBe(true);
    // The stored column, not the preview, which reads the contact live.
    expect((await stored(own.id)).counterpartyCountry).toBe("DE");
    expect((await get(own.id)).counterpartyCountry).toBe("DE");
    expect((await stored(states.id)).counterpartyCountry).toBe("FR");
    const same = await get(stranger.id);
    expect((await stored(stranger.id)).counterpartyCountry).toBeNull();
    expect(same.version).toBe(stranger.version);
  });

  it("a contact save that changes only the name moves no bill", async () => {
    const made = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.b,
    });
    const r = await run("update_contact", {
      id: c.b,
      company: "Supplier B Ltd",
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect((await get(made.id)).version).toBe(made.version);
  });

  it("a refused contact save leaves the bills alone", async () => {
    const made = await ok("create_bill", {
      ...bill({ counterpartyName: undefined }),
      contactId: c.a,
    });
    const r = await run("update_contact", { id: c.a, countryCode: "ZZZ" });
    expect(r.ok).toBe(false);
    expect((await get(made.id)).version).toBe(made.version);
  });
});
