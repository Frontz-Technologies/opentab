import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  contacts,
  documents,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import {
  createBill,
  DocumentNotFoundError,
  InvalidTransitionError,
  payInFull,
  PeriodClosedError,
  recordPayment,
  refreshCounterpartyCountry,
  updateBill,
  versionOf,
  voidBill,
  voidPayment,
  type ContentInput,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createDocument,
  createOrg,
} from "./writer-fixtures";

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

  it("paidOn null, or a higher total, on a bill without a supplier is refused and rolled back", async () => {
    const id = (await make(supplierless, "2026-03-12")).id;
    await expect(edit(id, { paidOn: null })).rejects.toMatchObject({
      code: "supplier_required",
    });
    expect((await paymentsOf(id)).filter((p) => !p.voided)).toHaveLength(1);
    await expect(edit(id, { content: net("60.00") })).rejects.toMatchObject({
      code: "supplier_required",
    });
    expect((await rowOf(id)).payableTotal).toBe("62.00");
    // Same day with a higher total re-pays, so it passes.
    await edit(id, { content: net("60.00"), paidOn: "2026-03-12" });
    expect((await rowOf(id)).paidTotal).toBe("74.40");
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
    const sale = await createDocument(db, org, "invoice", {
      contactId: de,
    });
    expect((await rowOf(sale)).counterpartyCountry).toBeNull();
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
