import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CapabilityError } from "@/lib/capabilities/core/errors";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  documents,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import {
  applyTransition,
  createBill,
  createDocument as writeDocument,
  createDocumentLink,
  createDocumentOnce,
  creditedAmount,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidTransitionError,
  payInFull,
  PeriodClosedError,
  recordPayment,
  refreshCounterpartyCountry,
  updateBill,
  updateDocument,
  versionOf,
  voidBill,
  voidPayment,
  type ContentInput,
} from "@/lib/books";
import { translate } from "@/lib/capabilities/areas/documents/errors";
import {
  asApp,
  closePeriod,
  createDocument,
  createOrg,
} from "./writer-fixtures";

// One test makes a payment appear between reading the bill's payments and locking the bill.
const hook = vi.hoisted(() => ({
  before: null as null | ((tx: unknown) => Promise<void>),
}));
vi.mock("@/lib/books/state", async (original) => {
  const real = await original<typeof import("@/lib/books/state")>();
  return {
    ...real,
    lockDocument: async (...args: Parameters<typeof real.lockDocument>) => {
      const run = hook.before;
      hook.before = null;
      if (run) await run(args[0]);
      return real.lockDocument(...args);
    },
  };
});

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;
let contact: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  contact = await newContact();
});
afterAll(async () => {
  await teardown();
});

async function newContact(country: string | null = null, orgId = org) {
  const [c] = await db
    .insert(contacts)
    .values({ orgId, displayName: "Supplier", countryCode: country })
    .returning({ id: contacts.id });
  return c.id;
}

/** One line of the given net at 24% S: 50.00 gives 62.00, 60.00 gives 74.40, 40.00 gives 49.60. */
const net = (price: string): ContentInput => ({
  mode: "computed",
  lines: [
    {
      name: "Rent",
      quantity: "1",
      unitPrice: price,
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
});

let keys = 0;
const make = (
  over: Record<string, unknown> = {},
  paidOn?: string,
  orgId = org,
) =>
  asApp(db, orgId, (tx) =>
    createBill(tx, {
      document: {
        orgId,
        kind: "bill",
        origin: "manual",
        contactId: contact,
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: net("50.00"),
        ...over,
      } as never,
      paidOn,
      importIdempotencyKey: `bill-${(keys += 1)}`,
    }),
  );
const rowOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];
/** The payments that paid the bill, oldest first: amount, whether void, day. */
const paymentsOf = async (id: string) =>
  (
    await db
      .select({
        amount: payments.amount,
        voidedAt: payments.voidedAt,
        paidOn: payments.paidOn,
        direction: payments.direction,
        contactId: payments.contactId,
        rate: payments.exchangeRate,
        createdAt: payments.createdAt,
        id: payments.id,
      })
      .from(paymentAllocations)
      .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(eq(paymentAllocations.documentId, id))
  )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((p) => ({
      id: p.id,
      amount: p.amount,
      voided: p.voidedAt !== null,
      paidOn: p.paidOn,
      direction: p.direction,
      contactId: p.contactId,
      rate: Number(p.rate),
    }));
const edit = (documentId: string, input: object, orgId = org) =>
  asApp(db, orgId, (tx) => updateBill(tx, { orgId, documentId, ...input }));
const payOut = (documentId: string, amount: string, paidOn = "2026-03-12") =>
  asApp(db, org, (tx) =>
    recordPayment(tx, {
      orgId: org,
      direction: "out",
      paidOn,
      amount,
      currencyCode: "EUR",
      allocations: [{ documentId, amount }],
    }),
  );
const billCount = async () =>
  (await db.select().from(documents).where(eq(documents.orgId, org))).length;

describe("createBill (T-22, T-17)", () => {
  it("paid at once: one payment out over the whole 62.00, nothing open", async () => {
    const { id, totals } = await make({}, "2026-03-12");
    expect(totals.payableTotal).toBe("62.00");
    expect(await paymentsOf(id)).toEqual([
      expect.objectContaining({
        amount: "62.00",
        voided: false,
        paidOn: "2026-03-12",
        direction: "out",
        contactId: contact,
      }),
    ]);
    expect((await rowOf(id)).paidTotal).toBe("62.00");
  });

  it("a bill in USD at 0.92 is paid in USD with its own rate", async () => {
    const { id } = await make(
      { currencyCode: "USD", exchangeRate: "0.92" },
      "2026-03-12",
    );
    const [p] = await db
      .select({ rate: payments.exchangeRate, cur: payments.currencyCode })
      .from(paymentAllocations)
      .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(eq(paymentAllocations.documentId, id));
    expect(p).toMatchObject({ cur: "USD" });
    expect(Number(p.rate)).toBe(0.92);
    // In the own currency the payment states no rate of its own.
    const eur = await make({}, "2026-03-12");
    const [q] = await db
      .select({ rate: payments.exchangeRate })
      .from(paymentAllocations)
      .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(eq(paymentAllocations.documentId, eur.id));
    expect(Number(q.rate)).toBe(1);
  });

  it("no supplier, '' and ' ': saved when paid at once, refused when not, a name alone passes", async () => {
    for (const none of [
      { contactId: null },
      { contactId: null, counterpartyName: "" },
      { contactId: null, counterpartyName: " " },
    ]) {
      const { id } = await make(none, "2026-03-12");
      expect((await rowOf(id)).contactId).toBeNull();
      const before = await billCount();
      await expect(make(none)).rejects.toMatchObject({
        code: "supplier_required",
      });
      expect(await billCount()).toBe(before);
    }
    const { id } = await make({
      contactId: null,
      counterpartyName: "Rent Ltd",
    });
    expect((await rowOf(id)).counterpartyName).toBe("Rent Ltd");
  });

  it("a payment in a closed period leaves no bill; an unreadable day is refused first", async () => {
    await closePeriod(db, org, "2026-04-01", "2026-04-30");
    const before = await billCount();
    await expect(make({}, "2026-04-10")).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
    for (const bad of ["", "2026-02-30", "12/03/2026"]) {
      await expect(make({}, bad)).rejects.toMatchObject({
        code: "invalid_date",
      });
    }
    expect(await billCount()).toBe(before);
  });

  it("the same key twice: one bill, one payment; after a void the repeat is refused", async () => {
    const send = () =>
      asApp(db, org, (tx) =>
        createBill(tx, {
          document: {
            orgId: org,
            kind: "bill",
            origin: "manual",
            contactId: contact,
            issueDate: "2026-03-10",
            currencyCode: "EUR",
            content: net("50.00"),
          },
          paidOn: "2026-03-12",
          importIdempotencyKey: "same-key",
        }),
      );
    const first = await send();
    const again = await send();
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ id: first.id, created: false });
    expect(await paymentsOf(first.id)).toHaveLength(1);
    await asApp(db, org, (tx) =>
      voidBill(tx, {
        orgId: org,
        documentId: first.id,
        withPayment: true,
      }),
    );
    await expect(send()).rejects.toMatchObject({ code: "invalid_status" });
  });

  it("another organisation's contact does not make a bill", async () => {
    const foreign = await newContact(null, other);
    const before = await billCount();
    await expect(make({ contactId: foreign })).rejects.toBeDefined();
    expect(await billCount()).toBe(before);
  });
});

describe("updateBill: the payment follows paidOn (T-15, T-16, T-17)", () => {
  it("a new total with the same day voids the first payment and pays 74.40; the same call twice adds none", async () => {
    const { id } = await make({}, "2026-03-12");
    const call = () =>
      edit(id, { content: net("60.00"), paidOn: "2026-03-12" });
    await call();
    expect(await paymentsOf(id)).toEqual([
      expect.objectContaining({ amount: "62.00", voided: true }),
      expect.objectContaining({ amount: "74.40", voided: false }),
    ]);
    await call();
    expect(await paymentsOf(id)).toHaveLength(2);
    expect(await rowOf(id)).toMatchObject({
      payableTotal: "74.40",
      paidTotal: "74.40",
    });
  });

  it("another day moves the payment; no paidOn leaves it; null voids it", async () => {
    const { id } = await make({}, "2026-03-12");
    await edit(id, { changes: { notes: "n" } });
    expect(await paymentsOf(id)).toHaveLength(1);
    await edit(id, { paidOn: "2026-03-14" });
    expect(await paymentsOf(id)).toEqual([
      expect.objectContaining({ paidOn: "2026-03-12", voided: true }),
      expect.objectContaining({ paidOn: "2026-03-14", voided: false }),
    ]);
    await edit(id, { paidOn: null });
    expect((await paymentsOf(id)).every((p) => p.voided)).toBe(true);
    expect((await rowOf(id)).paidTotal).toBe("0.00");
    // Open 62.00 again: a day pays it over the open balance.
    await edit(id, { paidOn: "2026-03-15" });
    expect((await rowOf(id)).paidTotal).toBe("62.00");
  });

  it("a total of 49.60 without paidOn is refused with the minimum 62.00; with paidOn the payment follows", async () => {
    const { id } = await make({}, "2026-03-12");
    await expect(edit(id, { content: net("40.00") })).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "62.00",
    });
    expect((await rowOf(id)).payableTotal).toBe("62.00");
    await edit(id, { content: net("40.00"), paidOn: "2026-03-12" });
    expect(await rowOf(id)).toMatchObject({
      payableTotal: "49.60",
      paidTotal: "49.60",
    });
  });

  it("two payments of 31.00, one partial payment and a shared payment are several_payments and change nothing", async () => {
    const two = (await make()).id;
    await payOut(two, "31.00");
    await payOut(two, "31.00");
    const part = (await make()).id;
    await payOut(part, "31.00");
    const a = (await make()).id;
    const b = (await make()).id;
    await asApp(db, org, (tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-03-12",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [
          { documentId: a, amount: "62.00" },
          { documentId: b, amount: "62.00" },
        ],
      }),
    );
    for (const id of [two, part, a]) {
      const before = await paymentsOf(id);
      await expect(
        edit(id, { changes: { notes: "x" }, paidOn: "2026-03-20" }),
      ).rejects.toMatchObject({ code: "several_payments" });
      await expect(
        asApp(db, org, (tx) =>
          voidBill(tx, { orgId: org, documentId: id, withPayment: true }),
        ),
      ).rejects.toMatchObject({ code: "several_payments" });
      expect(await paymentsOf(id)).toEqual(before);
      expect((await rowOf(id)).notes).toBeNull();
    }
  });

  it("a payment in a closed period refuses the whole save", async () => {
    const { id } = await make({}, "2026-03-12");
    await closePeriod(db, org, "2026-05-01", "2026-05-31");
    const version = versionOf((await rowOf(id)).updatedAt);
    await expect(
      edit(id, { changes: { notes: "late" }, paidOn: "2026-05-10" }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    expect(await rowOf(id)).toMatchObject({ notes: null });
    expect(versionOf((await rowOf(id)).updatedAt)).toBe(version);
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("a bill in a closed period can still be paid in an open one", async () => {
    const { id } = await make({ issueDate: "2026-06-10" });
    await closePeriod(db, org, "2026-06-01", "2026-06-30");
    await expect(edit(id, { changes: { notes: "x" } })).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
    const paid = await asApp(db, org, (tx) =>
      payInFull(tx, { orgId: org, documentId: id, paidOn: "2026-07-02" }),
    );
    expect(paid).toEqual({ paymentId: expect.any(String) });
    expect((await rowOf(id)).paidTotal).toBe("62.00");
    // Nothing open: nothing recorded.
    const none = await asApp(db, org, (tx) =>
      payInFull(tx, { orgId: org, documentId: id, paidOn: "2026-07-03" }),
    );
    expect(none).toBeNull();
  });

  it("payInFull pays what is open: 31.00 after a partial payment of 31.00", async () => {
    const { id } = await make();
    await payOut(id, "31.00");
    await asApp(db, org, (tx) =>
      payInFull(tx, { orgId: org, documentId: id, paidOn: "2026-03-13" }),
    );
    expect((await paymentsOf(id)).map((p) => p.amount)).toEqual([
      "31.00",
      "31.00",
    ]);
    expect((await rowOf(id)).paidTotal).toBe("62.00");
  });

  it("a stale version is refused as changed_elsewhere and nothing is written", async () => {
    const { id } = await make({}, "2026-03-12");
    const seen = versionOf((await rowOf(id)).updatedAt);
    await edit(id, { changes: { notes: "first" }, version: seen });
    await expect(
      edit(id, { changes: { notes: "second" }, version: seen, paidOn: null }),
    ).rejects.toMatchObject({ code: "changed_elsewhere" });
    expect((await rowOf(id)).notes).toBe("first");
    expect((await paymentsOf(id)).filter((p) => !p.voided)).toHaveLength(1);
  });

  it("absent, null, '' and an impossible day for paidOn", async () => {
    const { id } = await make({}, "2026-03-12");
    for (const bad of ["", "2026-13-01", "x"]) {
      await expect(edit(id, { paidOn: bad })).rejects.toMatchObject({
        code: "invalid_date",
      });
    }
    expect((await paymentsOf(id)).filter((p) => !p.voided)).toHaveLength(1);
  });

  it("sent back as read, the bill and its payment stay: text with line breaks, umlauts and Greek capitals", async () => {
    const notes = "Über\r\nΆΈΉ ΑΘΗΝΑ\nstraße";
    const { id } = await make(
      { notes, counterpartyName: "ΜΠΑΡ Ö" },
      "2026-03-12",
    );
    const row = await rowOf(id);
    await edit(id, {
      version: versionOf(row.updatedAt),
      changes: {
        notes: row.notes,
        counterpartyName: row.counterpartyName,
        dueDate: row.dueDate,
        counterpartyCountry: row.counterpartyCountry,
      },
      paidOn: "2026-03-12",
    });
    const back = await rowOf(id);
    expect(back).toMatchObject({
      notes,
      counterpartyName: "ΜΠΑΡ Ö",
      payableTotal: "62.00",
      paidTotal: "62.00",
    });
    expect(await paymentsOf(id)).toHaveLength(1);
  });
});

describe("the supplier holds on the result (T-22)", () => {
  const supplierless = { contactId: null, counterpartyName: "" };

  it("an unpaid bill cannot lose its supplier; a paid one can", async () => {
    const open = (await make()).id;
    await expect(
      edit(open, { changes: { contactId: null } }),
    ).rejects.toMatchObject({ code: "supplier_required" });
    expect((await rowOf(open)).contactId).toBe(contact);
    const paid = (await make({}, "2026-03-12")).id;
    await edit(paid, { changes: { contactId: null } });
    expect((await rowOf(paid)).contactId).toBeNull();
  });

  it("a bill without a supplier is not refused for it when an edit leaves the supplier alone", async () => {
    const id = (await make(supplierless, "2026-03-12")).id;
    await edit(id, { paidOn: null });
    expect((await paymentsOf(id)).filter((p) => !p.voided)).toHaveLength(0);
    await edit(id, { content: net("60.00") });
    expect((await rowOf(id)).payableTotal).toBe("74.40");
  });

  it("voidPayment stays allowed on a bill without a supplier", async () => {
    const id = (await make(supplierless, "2026-03-12")).id;
    const [p] = await paymentsOf(id);
    await asApp(db, org, (tx) =>
      voidPayment(tx, { orgId: org, paymentId: p.id }),
    );
    expect((await rowOf(id)).paidTotal).toBe("0.00");
  });
});

describe("voidBill (T-20)", () => {
  it("a paid bill without withPayment is refused and names void_payment; with it both are void", async () => {
    const { id } = await make({}, "2026-03-12");
    const err = await asApp(db, org, (tx) =>
      voidBill(tx, { orgId: org, documentId: id, withPayment: false }),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(InvalidTransitionError);
    expect(err.allowed).toContain("void_payment");
    expect((await rowOf(id)).status).toBe("booked");
    await asApp(db, org, (tx) =>
      voidBill(tx, {
        orgId: org,
        documentId: id,
        reason: "entered twice",
        withPayment: true,
      }),
    );
    expect(await rowOf(id)).toMatchObject({
      status: "void",
      voidReason: "entered twice",
      paidTotal: "0.00",
    });
    expect((await paymentsOf(id)).every((p) => p.voided)).toBe(true);
  });

  it("an unpaid bill voids with or without withPayment; a closed payment day refuses both", async () => {
    const a = (await make()).id;
    await asApp(db, org, (tx) =>
      voidBill(tx, { orgId: org, documentId: a, withPayment: true }),
    );
    expect((await rowOf(a)).status).toBe("void");
    const paid = (await make({}, "2026-08-05")).id;
    await closePeriod(db, org, "2026-08-01", "2026-08-31");
    await expect(
      voidBill(db, { orgId: org, documentId: paid, withPayment: true }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    expect((await rowOf(paid)).status).toBe("booked");
    expect((await paymentsOf(paid)).filter((p) => !p.voided)).toHaveLength(1);
  });
});

describe("country of a bill (T-22)", () => {
  it("a purchase takes the contact's country; a stated one stays; a sale takes none", async () => {
    const de = await newContact("de");
    expect(
      (await rowOf((await make({ contactId: de })).id)).counterpartyCountry,
    ).toBe("DE");
    expect(
      (
        await rowOf(
          (await make({ contactId: de, counterpartyCountry: "FR" })).id,
        )
      ).counterpartyCountry,
    ).toBe("FR");
    expect(
      (await rowOf((await make({ contactId: contact })).id))
        .counterpartyCountry,
    ).toBeNull();
    const sale = await asApp(db, org, (tx) =>
      writeDocument(tx, {
        orgId: org,
        kind: "invoice",
        origin: "manual",
        contactId: de,
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: net("50.00"),
      }),
    );
    expect((await rowOf(sale.id)).counterpartyCountry).toBeNull();
  });

  it("an edit that moves the bill to a contact with a country gives it; one that does not, leaves it", async () => {
    const es = await newContact("ES");
    const id = (await make()).id;
    await edit(id, { changes: { notes: "n" } });
    expect((await rowOf(id)).counterpartyCountry).toBeNull();
    await edit(id, { changes: { contactId: es } });
    expect((await rowOf(id)).counterpartyCountry).toBe("ES");
    // A country the contact gave moves with the bill to the next contact.
    const de = await newContact("DE");
    const follows = (await make({ contactId: de })).id;
    expect((await rowOf(follows)).counterpartyCountry).toBe("DE");
    await edit(follows, { changes: { contactId: es } });
    expect((await rowOf(follows)).counterpartyCountry).toBe("ES");
    const stated = (await make({ counterpartyCountry: "FR" })).id;
    await edit(stated, {
      changes: { contactId: es, counterpartyCountry: "IT" },
    });
    expect((await rowOf(stated)).counterpartyCountry).toBe("IT");
  });

  it("a corrected contact country reaches the bills that carried the old one, even in a closed period", async () => {
    const c = await newContact();
    const follows = (await make({ contactId: c, issueDate: "2026-09-10" })).id;
    const states = (
      await make({
        contactId: c,
        counterpartyCountry: "FR",
        issueDate: "2026-09-11",
      })
    ).id;
    await closePeriod(db, org, "2026-09-01", "2026-09-30");
    const version = versionOf((await rowOf(follows)).updatedAt);
    const run = (orgId = org, oldCountry: string | null = null) =>
      asApp(db, orgId, (tx) =>
        refreshCounterpartyCountry(tx, {
          orgId,
          contactId: c,
          oldCountry,
          newCountry: "de",
        }),
      );
    expect(await run()).toBe(1);
    expect((await rowOf(follows)).counterpartyCountry).toBe("DE");
    expect((await rowOf(follows)).updatedAt.getTime()).toBeGreaterThan(
      Number(version),
    );
    expect((await rowOf(states)).counterpartyCountry).toBe("FR");
    // The same call again finds nothing carrying the old value.
    expect(await run()).toBe(0);
    // Another organisation reaches nothing of ours.
    expect(await run(other)).toBe(0);
  });
});

describe("another organisation (as opentab_app)", () => {
  it("cannot edit, pay or void our bill, and nothing changes", async () => {
    const { id } = await make({}, "2026-03-12");
    const version = versionOf((await rowOf(id)).updatedAt);
    const foreign = [
      edit(id, { changes: { notes: "x" }, paidOn: null }, other),
      asApp(db, other, (tx) =>
        payInFull(tx, { orgId: other, documentId: id, paidOn: "2026-03-13" }),
      ),
      asApp(db, other, (tx) =>
        voidBill(tx, { orgId: other, documentId: id, withPayment: true }),
      ),
    ];
    for (const call of foreign) {
      await expect(call).rejects.toBeInstanceOf(DocumentNotFoundError);
    }
    expect(versionOf((await rowOf(id)).updatedAt)).toBe(version);
    expect((await paymentsOf(id)).filter((p) => !p.voided)).toHaveLength(1);
    const [row] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.orgId, org)));
    expect(row.status).toBe("booked");
  });

  it("an invoice is not a bill: updateBill and voidBill find nothing", async () => {
    const inv = await createDocument(db, org, "invoice");
    await expect(edit(inv, { changes: { notes: "x" } })).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
  });
});

/** A supplier credit of `amount`, linked to the bill for all of it. */
const credit = async (billId: string, amount: string) => {
  const of = await rowOf(billId);
  const id = await createDocument(db, org, "supplier_credit", {
    payable: amount,
    contactId: of.contactId,
    counterpartyName: of.counterpartyName,
  });
  await asApp(db, org, (tx) =>
    createDocumentLink(tx, {
      orgId: org,
      fromDocumentId: id,
      toDocumentId: billId,
      type: "credits",
      amount,
    }),
  );
  return id;
};
const pay = (id: string, paidOn: string) =>
  asApp(db, org, (tx) => payInFull(tx, { orgId: org, documentId: id, paidOn }));
const live = async (id: string) =>
  (await paymentsOf(id)).filter((p) => !p.voided);

describe("a save with the current version (EA-1)", () => {
  it("passes when it moves the payment: a new day, null, a lower total on the same day", async () => {
    const day = (await make({}, "2026-03-12")).id;
    const seen = async (id: string) => versionOf((await rowOf(id)).updatedAt);
    await edit(day, {
      changes: { notes: "a" },
      paidOn: "2026-03-14",
      version: await seen(day),
    });
    expect((await live(day)).map((p) => p.paidOn)).toEqual(["2026-03-14"]);
    const none = (await make({}, "2026-03-12")).id;
    await edit(none, { paidOn: null, version: await seen(none) });
    expect(await live(none)).toHaveLength(0);
    const lower = (await make({}, "2026-03-12")).id;
    await edit(lower, {
      content: net("40.00"),
      paidOn: "2026-03-12",
      version: await seen(lower),
    });
    expect(await rowOf(lower)).toMatchObject({
      payableTotal: "49.60",
      paidTotal: "49.60",
    });
  });

  it("a stale version is still refused when the payment would move", async () => {
    const id = (await make({}, "2026-03-12")).id;
    const old = versionOf((await rowOf(id)).updatedAt);
    await edit(id, { changes: { notes: "first" } });
    await expect(
      edit(id, { paidOn: "2026-03-14", version: old }),
    ).rejects.toMatchObject({ code: "changed_elsewhere" });
    expect((await live(id)).map((p) => p.paidOn)).toEqual(["2026-03-12"]);
  });
});

describe("a bill with a credit: the payment is what is left (EA-2)", () => {
  it("62.00 less a credit of 24.80 is paid 37.20; the same save twice keeps one payment, in a closed period too", async () => {
    const id = (await make()).id;
    await credit(id, "24.80");
    await pay(id, "2026-12-12");
    expect((await live(id)).map((p) => p.amount)).toEqual(["37.20"]);
    await closePeriod(db, org, "2026-12-01", "2026-12-31");
    for (const notes of ["a", "b"]) {
      await edit(id, { changes: { notes }, paidOn: "2026-12-12" });
    }
    expect(await paymentsOf(id)).toHaveLength(1);
    expect((await rowOf(id)).notes).toBe("b");
  });

  it("a higher total moves the payment: 74.40 less 24.80 is 49.60", async () => {
    const id = (await make()).id;
    await credit(id, "24.80");
    await pay(id, "2026-03-12");
    await edit(id, { content: net("60.00"), paidOn: "2026-03-12" });
    expect((await live(id)).map((p) => p.amount)).toEqual(["49.60"]);
  });

  it("a bill left without supplier by paying and crediting everything may be saved", async () => {
    const id = (await make()).id;
    await credit(id, "24.80");
    await pay(id, "2026-03-12");
    await edit(id, { changes: { contactId: null } });
    expect((await rowOf(id)).contactId).toBeNull();
  });
});

describe("the payment follows its payer and rate on the same day (EA-6)", () => {
  it("another rate or another contact records the payment again", async () => {
    const usd = (
      await make({ currencyCode: "USD", exchangeRate: "0.92" }, "2026-03-12")
    ).id;
    await edit(usd, {
      changes: { exchangeRate: "0.90" },
      paidOn: "2026-03-12",
    });
    expect((await paymentsOf(usd)).map((p) => [p.rate, p.voided])).toEqual([
      [0.92, true],
      [0.9, false],
    ]);
    const other2 = await newContact();
    const id = (await make({}, "2026-03-12")).id;
    await edit(id, { changes: { contactId: other2 }, paidOn: "2026-03-12" });
    expect((await paymentsOf(id)).map((p) => [p.contactId, p.voided])).toEqual([
      [contact, true],
      [other2, false],
    ]);
  });

  it("the same call twice, nothing else changed, keeps one payment", async () => {
    const id = (await make({}, "2026-03-12")).id;
    await edit(id, { paidOn: "2026-03-12" });
    await edit(id, { paidOn: "2026-03-12" });
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("a new contact without a tax ID sent: the old supplier's tax ID and country go; the new contact's country comes", async () => {
    const it = await newContact("IT");
    const id = (await make({ counterpartyTaxId: "DE123456789" })).id;
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "123456789",
      counterpartyCountry: "DE",
    });
    await edit(id, { changes: { contactId: it } });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: null,
      counterpartyCountry: "IT",
    });
    await edit(id, {
      changes: { contactId: contact, counterpartyTaxId: "DE123456789" },
    });
    expect(await rowOf(id)).toMatchObject({
      counterpartyTaxId: "123456789",
      counterpartyCountry: "DE",
    });
  });

  it("a repeat with paidOn whose stored bill is unpaid is a conflict that names it", async () => {
    const send = (paidOn?: string, key = "unpaid-key") =>
      asApp(db, org, (tx) =>
        createBill(tx, {
          document: {
            orgId: org,
            kind: "bill",
            origin: "manual",
            contactId: contact,
            issueDate: "2026-03-10",
            currencyCode: "EUR",
            content: net("50.00"),
          },
          paidOn,
          importIdempotencyKey: key,
        }),
      );
    const first = await send("2026-03-12");
    const [p] = await paymentsOf(first.id);
    await asApp(db, org, (tx) =>
      voidPayment(tx, { orgId: org, paymentId: p.id }),
    );
    await expect(send("2026-03-12")).rejects.toMatchObject({
      documentId: first.id,
      state: "unpaid",
    });
    const bare = await send(undefined, "bare-key");
    await expect(send("2026-03-12", "bare-key")).rejects.toMatchObject({
      documentId: bare.id,
      state: "unpaid",
    });
    expect(await live(first.id)).toHaveLength(0);
    expect(translate(await send("2026-03-12").catch((e) => e))).toMatchObject({
      code: "conflict",
    });
  });
});

describe("the contact's country on the result (EA-3)", () => {
  it("applies when the tax ID is cleared or unreadable, the bill moves, or the country is blank", async () => {
    const de = await newContact("DE");
    const stated = (over: object = {}) =>
      make({
        contactId: de,
        counterpartyCountry: "FR",
        counterpartyTaxId: "123456789",
        ...over,
      }).then((r) => r.id);
    const cases: [object, object][] = [
      [{ counterpartyTaxId: null }, { counterpartyTaxId: null }],
      [{ counterpartyTaxId: "???" }, { counterpartyTaxId: "???" }],
      [{ counterpartyCountry: "" }, {}],
      [{ counterpartyCountry: "  " }, {}],
      [{ counterpartyCountry: null }, {}],
    ];
    for (const [changes, expected] of cases) {
      const id = await stated();
      await edit(id, { changes });
      expect(await rowOf(id), JSON.stringify(changes)).toMatchObject({
        counterpartyCountry: "DE",
        ...expected,
      });
    }
    const moved = (await make()).id;
    expect((await rowOf(moved)).counterpartyCountry).toBeNull();
    await edit(moved, { changes: { contactId: de } });
    expect((await rowOf(moved)).counterpartyCountry).toBe("DE");
    // The same on create, a blank is not stated.
    const made = await make({ contactId: de, counterpartyCountry: " " });
    expect((await rowOf(made.id)).counterpartyCountry).toBe("DE");
  });
});

describe("what the rules of a bill refuse and allow elsewhere (EA-4, EA-5)", () => {
  it("paidOn alone leaves a bill in a closed period alone when the payment's day is open", async () => {
    const id = (await make({ issueDate: "2026-10-10" }, "2026-11-05")).id;
    await closePeriod(db, org, "2026-10-01", "2026-10-31");
    await edit(id, { paidOn: "2026-11-09" });
    expect((await live(id)).map((p) => p.paidOn)).toEqual(["2026-11-09"]);
    await edit(id, { paidOn: "2026-11-09" });
    expect(await paymentsOf(id)).toHaveLength(2);
    await expect(edit(id, { changes: { notes: "x" } })).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
  });

  it("the public writers keep the supplier rule whatever a caller passes", async () => {
    const id = (await make({}, "2026-03-12")).id;
    await expect(
      asApp(db, org, (tx) =>
        updateDocument(tx, {
          orgId: org,
          documentId: id,
          changes: { contactId: null, notes: "x" },
          supplierOptional: true,
        } as never),
      ),
    ).rejects.toMatchObject({ code: "supplier_required" });
    const bare = {
      orgId: org,
      kind: "bill",
      origin: "manual",
      issueDate: "2026-03-10",
      currencyCode: "EUR",
      content: net("50.00"),
    } as never;
    await expect(
      asApp(db, org, (tx) =>
        (writeDocument as (...a: unknown[]) => Promise<unknown>)(tx, bare, {
          supplierOptional: true,
        }),
      ),
    ).rejects.toMatchObject({ code: "supplier_required" });
    await expect(
      asApp(db, org, (tx) =>
        (createDocumentOnce as (...a: unknown[]) => Promise<unknown>)(
          tx,
          { ...(bare as object), importIdempotencyKey: "strict-key" },
          { supplierOptional: true },
        ),
      ),
    ).rejects.toMatchObject({ code: "supplier_required" });
  });

  it("voiding or re-linking the credit of a bill without supplier is allowed and leaves 24.80 open", async () => {
    const bare = async () => {
      const id = (await make()).id;
      const c = await credit(id, "24.80");
      await pay(id, "2026-03-12");
      await edit(id, { changes: { contactId: null } });
      return { id, c };
    };
    const credited = (id: string) =>
      asApp(db, org, (tx) => creditedAmount(tx, org, id));
    const voided = await bare();
    await asApp(db, org, (tx) =>
      applyTransition(tx, {
        orgId: org,
        documentId: voided.c,
        action: "void",
      }),
    );
    expect(await credited(voided.id)).toBe("0.00");
    const moved = await bare();
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: moved.c,
        toDocumentId: moved.id,
        type: "credits",
        amount: "10.00",
      }),
    );
    expect(await credited(moved.id)).toBe("10.00");
    // 62.00 paid 37.20 and credited 10.00 leaves 14.80: the bill is open without a supplier.
    expect((await rowOf(moved.id)).contactId).toBeNull();
  });
});

describe("survivors of the first round (EA-7)", () => {
  it("a payment that lands before the bill is locked is changed_elsewhere and nothing stays", async () => {
    const id = (await make()).id;
    hook.before = (tx) =>
      recordPayment(tx as never, {
        orgId: org,
        direction: "out",
        paidOn: "2026-03-12",
        amount: "62.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "62.00" }],
      }).then(() => undefined);
    await expect(edit(id, { paidOn: "2026-03-14" })).rejects.toMatchObject({
      code: "changed_elsewhere",
    });
    expect(hook.before).toBeNull();
    expect(await paymentsOf(id)).toEqual([]);
  });

  it("a currency change re-pays in the new currency; without paidOn it is currency_locked", async () => {
    const id = (
      await make({ currencyCode: "USD", exchangeRate: "0.92" }, "2026-03-12")
    ).id;
    await expect(
      edit(id, { changes: { currencyCode: "EUR" } }),
    ).rejects.toMatchObject({ code: "currency_locked" });
    await edit(id, {
      changes: { currencyCode: "EUR" },
      paidOn: "2026-03-12",
    });
    expect(await rowOf(id)).toMatchObject({
      currencyCode: "EUR",
      paidTotal: "62.00",
    });
    expect((await paymentsOf(id)).map((p) => p.voided)).toEqual([true, false]);
  });

  it("a refresh keeps booked purchases of the contact only: not void, not the old country in lower case, not another organisation", async () => {
    const c = await newContact();
    const other2 = await newContact(null, other);
    const carry = { contactId: c, counterpartyCountry: "DE" };
    const booked = (await make(carry)).id;
    const voided = (await make(carry)).id;
    await asApp(db, org, (tx) =>
      voidBill(tx, { orgId: org, documentId: voided, withPayment: false }),
    );
    const foreign = await createDocument(db, other, "bill", {
      contactId: other2,
      counterpartyCountry: "DE",
    });
    const run = (orgId: string, contactId: string) =>
      refreshCounterpartyCountry(db, {
        orgId,
        contactId,
        oldCountry: "de",
        newCountry: "fr",
      });
    // As the owner of the database: row-level security hides nothing here.
    expect(await run(org, other2)).toBe(0);
    expect((await rowOf(foreign)).counterpartyCountry).toBe("DE");
    expect(await run(other, c)).toBe(0);
    expect(await run(org, c)).toBe(1);
    expect((await rowOf(booked)).counterpartyCountry).toBe("FR");
    expect((await rowOf(voided)).counterpartyCountry).toBe("DE");
  });

  it("createBill takes only a bill; payInFull and voidBill find no invoice", async () => {
    await expect(make({ kind: "invoice" })).rejects.toMatchObject({
      code: "invalid_status",
    });
    const inv = await createDocument(db, org, "invoice");
    await expect(pay(inv, "2026-03-12")).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await expect(
      asApp(db, org, (tx) =>
        voidBill(tx, { orgId: org, documentId: inv, withPayment: true }),
      ),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
  });

  it("several_payments is a state reason, not an input error", () => {
    expect(
      translate(new InvalidContentError("several_payments", "x")),
    ).toMatchObject({ code: "invalid_state" });
  });
});

/** A payment of 62.00 on a bill, written by hand: its payer, rate, reference, means and note are its own. */
const payBy = (
  id: string,
  over: Record<string, unknown> = {},
  paidOn = "2026-03-12",
) =>
  asApp(db, org, (tx) =>
    recordPayment(tx, {
      orgId: org,
      direction: "out",
      paidOn,
      amount: "62.00",
      currencyCode: "EUR",
      meansCode: "30",
      reference: "RF18",
      notes: "wire",
      allocations: [{ documentId: id, amount: "62.00" }],
      ...over,
    } as never),
  );
const paymentRow = async (paymentId: string) =>
  (await db.select().from(payments).where(eq(payments.id, paymentId)))[0];

describe("a payment this edit did not change stays (FA-1)", () => {
  it("a new supplier does not change the payer of a payment in a closed period", async () => {
    const bill = (await make()).id;
    const { paymentId } = await payBy(
      bill,
      { contactId: contact },
      "2025-03-12",
    );
    await closePeriod(db, org, "2025-03-01", "2025-03-31");
    const next = await newContact();
    await expect(
      edit(bill, { changes: { contactId: next } }),
    ).rejects.toSatisfy(
      (e) =>
        (translate(e, "bill") as CapabilityError).extra?.issues?.[0]
          ?.message === "payment_period_closed",
    );
    expect((await rowOf(bill)).contactId).toBe(contact);
    expect((await paymentRow(paymentId)).contactId).toBe(contact);
  });

  it("says the same when the unchanged payment day is sent along", async () => {
    const bill = (await make()).id;
    await payBy(bill, { contactId: contact }, "2025-04-12");
    await closePeriod(db, org, "2025-04-01", "2025-04-30");
    await expect(
      edit(bill, {
        changes: { contactId: await newContact() },
        paidOn: "2025-04-12",
      }),
    ).rejects.toSatisfy(
      (e) =>
        (translate(e, "bill") as CapabilityError).extra?.issues?.[0]
          ?.message === "payment_period_closed",
    );
    expect((await rowOf(bill)).contactId).toBe(contact);
  });

  it("a new supplier name alone does not move the payer of a payment", async () => {
    const bill = (await make()).id;
    const other = await newContact();
    const { paymentId } = await payBy(bill, { contactId: other });
    await edit(bill, { changes: { counterpartyName: "Renamed supplier" } });
    expect((await paymentRow(paymentId)).contactId).toBe(other);
  });

  it("a notes save with the same day leaves a payment at another rate, payer or none, in a closed period too", async () => {
    const usd = (await make({ currencyCode: "USD", exchangeRate: "0.92" })).id;
    const { paymentId } = await payBy(usd, {
      currencyCode: "USD",
      exchangeRate: "0.95",
      contactId: await newContact(),
    });
    await edit(usd, { changes: { notes: "a" }, paidOn: "2026-03-12" });
    const bare = (await make()).id;
    const second = await payBy(bare, { contactId: null }, "2026-11-12");
    await closePeriod(db, org, "2026-11-01", "2026-11-30");
    await edit(bare, { changes: { notes: "a" }, paidOn: "2026-11-12" });
    for (const [bill, paymentId2] of [
      [usd, paymentId],
      [bare, second.paymentId],
    ]) {
      expect((await paymentsOf(bill)).map((p) => [p.id, p.voided])).toEqual([
        [paymentId2, false],
      ]);
    }
    expect(await paymentRow(paymentId)).toMatchObject({
      exchangeRate: "0.95000000",
      reference: "RF18",
      meansCode: "30",
      notes: "wire",
    });
  });
});

describe("a payment that is paid again keeps its words (FA-3)", () => {
  it("a new total, a new day or a new rate carries reference, means and note over", async () => {
    const id = (await make({}, undefined)).id;
    await payBy(id, { contactId: contact });
    await edit(id, { content: net("60.00"), paidOn: "2026-03-12" });
    await edit(id, { paidOn: "2026-03-20" });
    const live1 = await live(id);
    expect(live1.map((p) => [p.amount, p.paidOn])).toEqual([
      ["74.40", "2026-03-20"],
    ]);
    expect(await paymentRow(live1[0].id)).toMatchObject({
      reference: "RF18",
      meansCode: "30",
      notes: "wire",
    });
    const usd = (await make({ currencyCode: "USD", exchangeRate: "0.92" })).id;
    await payBy(usd, {
      currencyCode: "USD",
      exchangeRate: "0.92",
      contactId: contact,
    });
    await edit(usd, {
      changes: { exchangeRate: "0.90" },
      paidOn: "2026-03-12",
    });
    expect(await paymentRow((await live(usd))[0].id)).toMatchObject({
      exchangeRate: "0.90000000",
      reference: "RF18",
      notes: "wire",
    });
  });
});

describe("a tax ID stated without a contact stays when one is linked (FA-2)", () => {
  it("Rent Ltd with DE123456789 keeps name, tax ID and country; a move between contacts clears them (FA-4)", async () => {
    const it = await newContact("IT");
    const id = (
      await make({
        contactId: null,
        counterpartyName: "Rent Ltd",
        counterpartyTaxId: "DE123456789",
      })
    ).id;
    await edit(id, { changes: { contactId: it } });
    expect(await rowOf(id)).toMatchObject({
      counterpartyName: "Rent Ltd",
      counterpartyTaxId: "123456789",
      counterpartyCountry: "DE",
    });
    const [berlin] = await db
      .insert(contacts)
      .values({
        orgId: org,
        displayName: "Berlin Supplies",
        countryCode: "DE",
        addressLine1: "Hauptstrasse 1",
        city: "Berlin",
      })
      .returning({ id: contacts.id });
    const from = (
      await make({
        contactId: it,
        counterpartyName: "Old Ltd",
        counterpartyDetails: { addressLine1: "Old Street 1" },
      })
    ).id;
    expect(await rowOf(from)).toMatchObject({ counterpartyName: "Old Ltd" });
    await edit(from, { changes: { contactId: berlin.id } });
    expect(await rowOf(from)).toMatchObject({
      counterpartyName: null,
      counterpartyDetails: null,
      counterpartyTaxId: null,
      counterpartyCountry: "DE",
    });
    // What the call states about the new supplier stays.
    const stated = (await make({ contactId: it })).id;
    await edit(stated, {
      changes: { contactId: berlin.id, counterpartyName: "Berlin GmbH" },
    });
    expect(await rowOf(stated)).toMatchObject({
      counterpartyName: "Berlin GmbH",
    });
    // A save that sends the same contact again moves nothing.
    await edit(stated, { changes: { contactId: berlin.id, notes: "n" } });
    expect(await rowOf(stated)).toMatchObject({
      counterpartyName: "Berlin GmbH",
    });
  });
});

describe("a bill credited after it was paid keeps what was really paid", () => {
  const paidThenCredited = async (amount: string) => {
    const id = (await make({}, "2026-03-12")).id;
    await credit(id, amount);
    return id;
  };

  it.each(["24.80", "62.00"])(
    "62.00 paid, then a credit of %s: notes, an unchanged save and the same lines leave the payment, in a closed period too; a new supplier is refused",
    async (amount) => {
      const day = amount === "24.80" ? "2027-01-10" : "2027-02-10";
      const id = (await make({}, day)).id;
      await credit(id, amount);
      await closePeriod(
        db,
        org,
        day.slice(0, 8) + "01",
        day.slice(0, 8) + "28",
      );
      await edit(id, { paidOn: day });
      await edit(id, { content: net("50.00"), paidOn: day });
      await edit(id, { changes: { notes: "a" }, paidOn: day });
      await expect(
        edit(id, {
          changes: { contactId: await newContact() },
          paidOn: day,
        }),
      ).rejects.toBeInstanceOf(PeriodClosedError);
      expect(await rowOf(id)).toMatchObject({
        notes: "a",
        contactId: contact,
      });
      expect((await paymentsOf(id)).map((p) => [p.amount, p.voided])).toEqual([
        ["62.00", false],
      ]);
    },
  );

  it("another day and a lower total are refused and change nothing; null voids the payment", async () => {
    const id = await paidThenCredited("24.80");
    await expect(edit(id, { paidOn: "2026-03-14" })).rejects.toMatchObject({
      code: "several_payments",
    });
    await expect(
      edit(id, { content: net("40.00"), paidOn: "2026-03-12" }),
    ).rejects.toMatchObject({ code: "total_below_committed" });
    expect((await live(id)).map((p) => [p.amount, p.paidOn])).toEqual([
      ["62.00", "2026-03-12"],
    ]);
    await edit(id, { paidOn: null });
    expect(await live(id)).toEqual([]);
  });

  it("a total that needs more than was paid is paid in full: 124.00 less 24.80 is 99.20", async () => {
    const id = await paidThenCredited("24.80");
    await edit(id, { content: net("65.00"), paidOn: "2026-03-12" });
    expect((await live(id)).map((p) => p.amount)).toEqual(["62.00"]);
    await edit(id, { content: net("100.00"), paidOn: "2026-03-12" });
    expect((await live(id)).map((p) => p.amount)).toEqual(["99.20"]);
  });
});
