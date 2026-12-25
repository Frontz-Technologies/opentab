import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, paymentAllocations, payments } from "@opentab/db/schema";
import {
  createDocumentLink,
  DocumentConflictError,
  DocumentNotFoundError,
  openBalance,
  PaymentRefusedError,
  PeriodClosedError,
  recordPayment,
  voidPayment,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createContact,
  createDocument,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgB = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

type Pay = {
  amount: string;
  allocations: { documentId: string; amount: string }[];
  paidOn?: string;
  currencyCode?: string;
  direction?: "in" | "out";
  exchangeRate?: string | null;
  contactId?: string;
};

const pay = (orgId: string, args: Pay) =>
  asApp(db, orgId, (tx) =>
    recordPayment(tx, {
      orgId,
      direction: args.direction ?? "in",
      paidOn: args.paidOn ?? "2026-04-10",
      currencyCode: args.currencyCode ?? "EUR",
      amount: args.amount,
      exchangeRate: args.exchangeRate,
      contactId: args.contactId,
      allocations: args.allocations,
    }),
  );

const voidIt = (orgId: string, paymentId: string) =>
  asApp(db, orgId, (tx) => voidPayment(tx, { orgId, paymentId }));

const paidOf = async (id: string) => {
  const [row] = await db
    .select({ paidTotal: documents.paidTotal })
    .from(documents)
    .where(eq(documents.id, id));
  return row.paidTotal;
};

const expectRefused = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PaymentRefusedError);
  expect((error as PaymentRefusedError).code).toBe(code);
};

const alloc = (documentId: string, amount: string) => ({ documentId, amount });

describe("R-14: amounts, exchange rate and database errors", () => {
  it("refuses 0.50 JPY for the payment and for an allocation, and takes 100 JPY", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice", {
      currencyCode: "JPY",
      payable: "1000.00",
    });
    const yen = { currencyCode: "JPY", exchangeRate: "0.0062" };
    await expectRefused(
      pay(org, { ...yen, amount: "0.50", allocations: [] }),
      "invalid_amount",
    );
    await expectRefused(
      pay(org, {
        ...yen,
        amount: "100.00",
        allocations: [alloc(invoice, "0.50")],
      }),
      "invalid_amount",
    );
    await pay(org, {
      ...yen,
      amount: "100.00",
      allocations: [alloc(invoice, "100.00")],
    });
    expect(await paidOf(invoice)).toBe("100.00");
  });

  it("needs a rate for a foreign currency and takes 1 only for the base currency", async () => {
    const org = await createOrg(db);
    const usd = await createDocument(db, org, "invoice", {
      currencyCode: "USD",
    });
    await expectRefused(
      pay(org, {
        amount: "10.00",
        currencyCode: "USD",
        allocations: [alloc(usd, "10.00")],
      }),
      "exchange_rate_required",
    );
    // U-3: a null rate is no rate, never 1
    await expectRefused(
      pay(org, {
        amount: "10.00",
        currencyCode: "USD",
        exchangeRate: null,
        allocations: [alloc(usd, "10.00")],
      }),
      "exchange_rate_required",
    );
    await pay(org, {
      amount: "10.00",
      currencyCode: "USD",
      exchangeRate: "0.92",
      allocations: [alloc(usd, "10.00")],
    });
    const eur = await createDocument(db, org, "invoice");
    await pay(org, { amount: "10.00", allocations: [alloc(eur, "10.00")] });
    const [row] = await db
      .select({ rate: payments.exchangeRate })
      .from(payments)
      .where(eq(payments.orgId, org));
    expect(row.rate).toBe("0.92000000");
  });

  it("turns a database refusal into a typed error and leaves nothing behind", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expect(
      pay(org, {
        amount: "10.00",
        contactId: randomUUID(),
        allocations: [alloc(invoice, "10.00")],
      }),
    ).rejects.toMatchObject({
      constructor: DocumentConflictError,
      code: "reference",
    });
    expect(await paidOf(invoice)).toBe("0.00");
  });
});

describe("R-16: the payment's contact is who paid", () => {
  it("takes a payer that is not the document's contact, and none at all", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const payer = await createContact(db, org);
    const { paymentId } = await pay(org, {
      amount: "10.00",
      contactId: payer,
      allocations: [alloc(invoice, "10.00")],
    });
    await pay(org, { amount: "5.00", allocations: [alloc(invoice, "5.00")] });
    const rows = await db
      .select({ id: payments.id, contactId: payments.contactId })
      .from(payments)
      .where(eq(payments.orgId, org));
    expect(rows.find((r) => r.id === paymentId)?.contactId).toBe(payer);
    expect(rows.filter((r) => r.contactId === null)).toHaveLength(1);
  });
});

describe("recordPayment", () => {
  it("accumulates partial payments and refuses beyond the open balance", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice", {
      payable: "124.00",
    });
    await pay(org, {
      amount: "50.00",
      allocations: [alloc(invoice, "50.00")],
    });
    expect(await paidOf(invoice)).toBe("50.00");
    await pay(org, {
      amount: "74.00",
      allocations: [alloc(invoice, "74.00")],
    });
    expect(await paidOf(invoice)).toBe("124.00");
    await expectRefused(
      pay(org, { amount: "0.01", allocations: [alloc(invoice, "0.01")] }),
      "exceeds_open_balance",
    );
  });

  it("refuses a currency other than the document's", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expectRefused(
      pay(org, {
        amount: "100.00",
        currencyCode: "USD",
        exchangeRate: "1.1",
        allocations: [alloc(invoice, "100.00")],
      }),
      "currency_mismatch",
    );
  });

  it("splits one payment across two documents", async () => {
    const org = await createOrg(db);
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    await pay(org, {
      amount: "100.00",
      allocations: [alloc(a, "60.00"), alloc(b, "40.00")],
    });
    expect(await paidOf(a)).toBe("60.00");
    expect(await paidOf(b)).toBe("40.00");
    const rows = await db
      .select()
      .from(paymentAllocations)
      .where(eq(paymentAllocations.orgId, org));
    expect(rows).toHaveLength(2);
  });

  it("reduces the open balance by the amount of an issued credit link", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice", {
      payable: "124.00",
    });
    const credit = await createDocument(db, org, "credit_note", {
      payable: "24.00",
    });
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "24.00",
      }),
    );
    await expectRefused(
      pay(org, { amount: "100.01", allocations: [alloc(invoice, "100.01")] }),
      "exceeds_open_balance",
    );
    await pay(org, {
      amount: "100.00",
      allocations: [alloc(invoice, "100.00")],
    });
    expect(await paidOf(invoice)).toBe("100.00");
  });

  it("refuses payment on a fully credited invoice", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const credit = await createDocument(db, org, "credit_note");
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "100.00",
      }),
    );
    await expectRefused(
      pay(org, { amount: "1.00", allocations: [alloc(invoice, "1.00")] }),
      "exceeds_open_balance",
    );
  });

  it("keeps one rule: a credit of 99.97 on 100.00 settles it, a payment of 0.03 is refused", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const credit = await createDocument(db, org, "credit_note");
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: invoice,
        type: "credits",
        amount: "99.97",
      }),
    );
    await expectRefused(
      pay(org, { amount: "0.03", allocations: [alloc(invoice, "0.03")] }),
      "exceeds_open_balance",
    );
    expect(await paidOf(invoice)).toBe("0.00");
  });

  it("a payment of 99.97 on 100.00 leaves 0.03: the tolerance is for credits", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await pay(org, {
      amount: "99.97",
      allocations: [alloc(invoice, "99.97")],
    });
    await expectRefused(
      pay(org, { amount: "0.04", allocations: [alloc(invoice, "0.04")] }),
      "exceeds_open_balance",
    );
    await pay(org, { amount: "0.03", allocations: [alloc(invoice, "0.03")] });
    expect(await paidOf(invoice)).toBe("100.00");
  });

  it("a draft credit note and a link without an amount reduce nothing", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const noAmount = await createDocument(db, org, "credit_note");
    const draft = await createDocument(db, org, "credit_note", {
      status: "draft",
    });
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: noAmount,
        toDocumentId: invoice,
        type: "credits",
      }),
    );
    await asApp(db, org, (tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: draft,
        toDocumentId: invoice,
        type: "credits",
        amount: "50.00",
      }),
    );
    await pay(org, {
      amount: "100.00",
      allocations: [alloc(invoice, "100.00")],
    });
    expect(await paidOf(invoice)).toBe("100.00");
  });

  it("refuses allocations above the payment; overpayment stays unallocated", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expectRefused(
      pay(org, { amount: "50.00", allocations: [alloc(invoice, "60.00")] }),
      "allocation_exceeds_payment",
    );
    const { paymentId } = await pay(org, {
      amount: "150.00",
      allocations: [alloc(invoice, "100.00")],
    });
    expect(await paidOf(invoice)).toBe("100.00");
    const rows = await db
      .select()
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentId, paymentId));
    expect(rows).toHaveLength(1);
    const [row] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row.amount).toBe("150.00");
  });

  it("keeps a payment with no allocation as unallocated", async () => {
    const org = await createOrg(db);
    const { paymentId } = await pay(org, { amount: "20.00", allocations: [] });
    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(rows).toHaveLength(1);
  });

  it("refuses a direction that does not fit the document", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const bill = await createDocument(db, org, "bill");
    await expectRefused(
      pay(org, {
        amount: "100.00",
        direction: "out",
        allocations: [alloc(invoice, "100.00")],
      }),
      "direction_mismatch",
    );
    await expectRefused(
      pay(org, { amount: "100.00", allocations: [alloc(bill, "100.00")] }),
      "direction_mismatch",
    );
    await pay(org, {
      amount: "100.00",
      direction: "out",
      allocations: [alloc(bill, "100.00")],
    });
    expect(await paidOf(bill)).toBe("100.00");
  });

  it("refuses a draft, a quote, a void invoice and a credit note", async () => {
    const org = await createOrg(db);
    const ids = [
      await createDocument(db, org, "invoice", { status: "draft" }),
      await createDocument(db, org, "quote"),
      await createDocument(db, org, "invoice", {
        status: "void",
        voidedAt: new Date(),
      }),
      await createDocument(db, org, "credit_note"),
    ];
    for (const id of ids) {
      await expectRefused(
        pay(org, { amount: "10.00", allocations: [alloc(id, "10.00")] }),
        "not_payable",
      );
    }
  });

  it("guards the payment date only: an invoice of a closed period can be paid", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice", {
      issueDate: "2026-02-10",
    });
    await closePeriod(db, org, "2026-01-01", "2026-03-31");
    await expect(
      pay(org, {
        amount: "10.00",
        paidOn: "2026-02-01",
        allocations: [alloc(invoice, "10.00")],
      }),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    await pay(org, {
      amount: "10.00",
      paidOn: "2026-04-10",
      allocations: [alloc(invoice, "10.00")],
    });
    expect(await paidOf(invoice)).toBe("10.00");
  });

  it("refuses invalid amounts and the same document twice", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expectRefused(
      pay(org, { amount: "0", allocations: [] }),
      "invalid_amount",
    );
    await expectRefused(
      pay(org, { amount: "10.00", allocations: [alloc(invoice, "-5.00")] }),
      "invalid_amount",
    );
    await expectRefused(
      pay(org, {
        amount: "100.00",
        allocations: [alloc(invoice, "50.00"), alloc(invoice, "50.00")],
      }),
      "duplicate_allocation",
    );
  });

  it("leaves no payment row after a refusal", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expectRefused(
      pay(org, { amount: "50.00", allocations: [alloc(invoice, "60.00")] }),
      "allocation_exceeds_payment",
    );
    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.orgId, org));
    expect(rows).toHaveLength(0);
  });

  it("scopes its own queries to the organisation (as owner, without RLS)", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expect(
      recordPayment(db as never, {
        orgId: orgB,
        direction: "in",
        paidOn: "2026-04-10",
        amount: "50.00",
        currencyCode: "EUR",
        allocations: [alloc(invoice, "50.00")],
      }),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
  });

  it("does not see another organisation's document", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await expect(
      pay(orgB, { amount: "50.00", allocations: [alloc(invoice, "50.00")] }),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
    expect(await paidOf(invoice)).toBe("0.00");
  });
});

describe("voidPayment", () => {
  it("takes the allocations back", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    await pay(org, { amount: "20.00", allocations: [alloc(invoice, "20.00")] });
    const { paymentId } = await pay(org, {
      amount: "50.00",
      allocations: [alloc(invoice, "50.00")],
    });
    await voidIt(org, paymentId);
    expect(await paidOf(invoice)).toBe("20.00");
    const [row] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));
    expect(row.voidedAt).not.toBeNull();
  });

  it("refuses a second void and an unknown payment", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const { paymentId } = await pay(org, {
      amount: "50.00",
      allocations: [alloc(invoice, "50.00")],
    });
    await voidIt(org, paymentId);
    await expectRefused(voidIt(org, paymentId), "payment_voided");
    await expectRefused(voidIt(org, randomUUID()), "payment_not_found");
    expect(await paidOf(invoice)).toBe("0.00");
  });

  it("refuses a payment dated in a closed period", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const { paymentId } = await pay(org, {
      amount: "50.00",
      paidOn: "2026-04-10",
      allocations: [alloc(invoice, "50.00")],
    });
    await closePeriod(db, org, "2026-04-01", "2026-04-30");
    await expect(voidIt(org, paymentId)).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
    expect(await paidOf(invoice)).toBe("50.00");
  });

  it("does not see another organisation's payment", async () => {
    const org = await createOrg(db);
    const invoice = await createDocument(db, org, "invoice");
    const { paymentId } = await pay(org, {
      amount: "50.00",
      allocations: [alloc(invoice, "50.00")],
    });
    await expectRefused(voidIt(orgB, paymentId), "payment_not_found");
    expect(await paidOf(invoice)).toBe("50.00");
  });
});

describe("openBalance", () => {
  it("subtracts payments and credit amounts, never below zero", () => {
    const base = { payableTotal: "124.00", paidTotal: "50.00" };
    expect(openBalance({ ...base, credits: ["24.00", null] })).toBe("50.00");
    expect(openBalance({ ...base, credits: ["500.00"] })).toBe("0.00");
    expect(openBalance({ ...base, credits: [] })).toBe("74.00");
  });
});
