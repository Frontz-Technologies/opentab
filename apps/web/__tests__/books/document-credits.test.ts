import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, type SQL } from "drizzle-orm";
import { PgDialect, PgSelectBase } from "drizzle-orm/pg-core";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks, documents } from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentLink,
  createDocumentLinks,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  lockDocuments,
  restoreDocument,
  updateDocument,
  softDeleteDocument,
} from "@/lib/books";
import { creditedAmount } from "@/lib/books/credits";
import { lockWithLinks } from "@/lib/books/state";
import {
  asApp,
  addLine,
  createDocument,
  createOrg,
  editDocument,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const run = <T>(fn: (tx: Parameters<typeof lockDocuments>[0]) => Promise<T>) =>
  asApp(db, org, fn);
const link = (from: string, to: string, amount: string) =>
  run((tx) =>
    createDocumentLink(tx, {
      orgId: org,
      fromDocumentId: from,
      toDocumentId: to,
      type: "credits",
      amount,
    }),
  );
const issue = (documentId: string) =>
  run((tx) => applyTransition(tx, { orgId: org, documentId, action: "issue" }));
const draftCredit = async (payable = "100.00") => {
  const id = await createDocument(db, org, "credit_note", {
    status: "draft",
    number: null,
    payable,
  });
  await addLine(db, org, id);
  return id;
};
const save = (documentId: string, price: string) =>
  run((tx) =>
    editDocument(tx, {
      orgId: org,
      documentId,
      content: {
        mode: "computed",
        lines: [{ name: "x", quantity: "1", unitPrice: price, taxes: [] }],
      },
    }),
  );

describe("only issued credits count against a document", () => {
  it("lets two drafts link, then refuses the second at issue", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const a = await draftCredit();
    const b = await draftCredit();
    await link(a, invoice, "100.00");
    await link(b, invoice, "100.00");
    expect(await run((tx) => creditedAmount(tx, org, invoice))).toBe("0.00");
    await issue(a);
    expect(await run((tx) => creditedAmount(tx, org, invoice))).toBe("100.00");
    await expect(issue(b)).rejects.toMatchObject({
      constructor: InvalidLinkError,
      code: "over_credit",
      remaining: "0.00",
    });
  });

  it("checks again at restore", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const a = await draftCredit();
    const b = await draftCredit();
    await link(a, invoice, "100.00");
    await link(b, invoice, "100.00");
    await run((tx) => softDeleteDocument(tx, { orgId: org, documentId: a }));
    await issue(b);
    await expect(
      run((tx) => restoreDocument(tx, { orgId: org, documentId: a })),
    ).rejects.toMatchObject({ code: "over_credit" });
  });

  it("an invoice fully credited allows no payment", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const a = await draftCredit();
    await link(a, invoice, "100.00");
    await issue(a);
    const err = await issue(invoice).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: "invoice", status: "issued" });
    expect((err as { allowed: string[] }).allowed).not.toContain(
      "record_payment",
    );
  });
});

const voidDoc = (id: string) =>
  db.update(documents).set({ status: "void" }).where(eq(documents.id, id));
const external = (kind: "credit_note", over = {}) =>
  createDocument(db, org, kind, {
    issuer: "external",
    origin: "integration",
    integration: "mydata",
    contactId: null,
    ...over,
  });

describe("a void target takes no credit", () => {
  it("refuses to issue or restore a credit linked before the invoice was voided", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const a = await draftCredit();
    await link(a, invoice, "40.00");
    await voidDoc(invoice);
    await expect(issue(a)).rejects.toMatchObject({ code: "void_document" });
    await run((tx) => softDeleteDocument(tx, { orgId: org, documentId: a }));
    await expect(
      run((tx) => restoreDocument(tx, { orgId: org, documentId: a })),
    ).rejects.toMatchObject({ code: "void_document" });
  });

  it("refuses to save a draft credit with a single link to a void invoice", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const a = await draftCredit();
    await link(a, invoice, "100.00");
    await voidDoc(invoice);
    await expect(save(a, "30.00")).rejects.toMatchObject({
      code: "void_document",
    });
  });

  it("keeps an external credit note: its link stays", async () => {
    const bill = await createDocument(db, org, "bill", {
      contactId: null,
      counterpartyName: "Supplier",
    });
    const credit = await createDocument(db, org, "supplier_credit", {
      contactId: null,
      counterpartyName: "Supplier",
    });
    await run((tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: bill,
        type: "credits",
        amount: "100.00",
      }),
    );
    await voidDoc(bill);
    await expect(save(credit, "30.00")).resolves.toBeDefined();
  });
});

const fromSource = { origin: "integration", integration: "mydata" };

describe("an external credit note above the cap", () => {
  const linkRaw = (from: string, to: string, amount?: string) =>
    run((tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: from,
        toDocumentId: to,
        type: "credits",
        amount,
      }),
    );
  const amountOf = async (from: string) =>
    (
      await db
        .select()
        .from(documentLinks)
        .where(eq(documentLinks.fromDocumentId, from))
    )[0]?.amount;

  it("stores the link with no amount, replacing the old one", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await external("credit_note", { payable: "500.00" });
    await linkRaw(credit, invoice, "40.00");
    expect(await amountOf(credit)).toBe("40.00");
    await linkRaw(credit, invoice, "300.00");
    expect(await amountOf(credit)).toBeNull();
  });

  it("keeps the split when linked again with no amount", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await external("credit_note");
    await linkRaw(credit, invoice, "40.00");
    await linkRaw(credit, invoice);
    expect(await amountOf(credit)).toBe("40.00");
  });
});

describe("a saved total keeps covering what is committed", () => {
  it("refuses a bill total below what booked credits took", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit");
    await link(credit, bill, "60.00");
    await expect(save(bill, "50.00")).rejects.toMatchObject({
      constructor: InvalidContentError,
      code: "total_below_committed",
      minimum: "60.00",
    });
    await expect(save(bill, "60.00")).resolves.toBeDefined();
  });

  it("refuses an invoice total below what is paid", async () => {
    const invoice = await createDocument(db, org, "bill", {
      paidTotal: "50.00",
    });
    await expect(save(invoice, "40.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "50.00",
    });
  });

  it("moves the amount of a credit note's single link with its total", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await link(credit, invoice, "100.00");
    await save(credit, "30.00");
    const [row] = await db
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, credit));
    expect(row.amount).toBe("30.00");
    await expect(save(credit, "130.00")).rejects.toMatchObject({
      code: "over_credit",
      remaining: "100.00",
    });
  });

  it("refuses a credit total below the sum of two links", async () => {
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await link(credit, a, "60.00");
    await link(credit, b, "40.00");
    await expect(save(credit, "90.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "100.00",
    });
  });
});

describe("R-7: a credit's only link follows its total only when it was the whole total", () => {
  it("keeps 60 of 100 when the credit is saved unchanged: the bill stays open for 40", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit");
    await link(credit, bill, "60.00");
    await save(credit, "100.00");
    const [row] = await db
      .select()
      .from(documentLinks)
      .where(eq(documentLinks.fromDocumentId, credit));
    expect(row.amount).toBe("60.00");
    const credited = await run((tx) => creditedAmount(tx, org, bill));
    expect(credited).toBe("60.00");
    expect(100 - Number(credited)).toBe(40);
  });

  it("keeps the part when the total grows, and refuses a total below the part", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit");
    await link(credit, bill, "60.00");
    await save(credit, "150.00");
    expect(
      (
        await db
          .select()
          .from(documentLinks)
          .where(eq(documentLinks.fromDocumentId, credit))
      )[0].amount,
    ).toBe("60.00");
    await expect(save(credit, "50.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "60.00",
    });
  });

  it("refuses to empty a linked draft credit", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await link(credit, invoice, "100.00");
    await expect(
      run((tx) =>
        updateDocument(tx, {
          orgId: org,
          documentId: credit,
          changes: {},
          content: { mode: "computed", lines: [] },
        }),
      ),
    ).rejects.toMatchObject({
      constructor: InvalidContentError,
      code: "total_below_committed",
    });
  });
});

describe("R-10: the total covers paid plus credited", () => {
  it("refuses 60.00 on a bill with 30.00 paid and 40.00 credited, takes 70.00", async () => {
    const bill = await createDocument(db, org, "bill", { paidTotal: "30.00" });
    const credit = await createDocument(db, org, "supplier_credit");
    await link(credit, bill, "40.00");
    await expect(save(bill, "60.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "70.00",
    });
    await expect(save(bill, "70.00")).resolves.toBeDefined();
  });

  it("returns the amount stored: the amount, or null above the cap of a credit issued elsewhere", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit", {
      payable: "500.00",
      ...fromSource,
    });
    const send = (amount?: string) =>
      run((tx) =>
        createDocumentLinks(tx, {
          orgId: org,
          fromDocumentId: credit,
          links: [{ toDocumentId: bill, type: "credits", amount }],
        }),
      );
    expect(await send("60.00")).toEqual([
      { toDocumentId: bill, amount: "60.00" },
    ]);
    expect(await send("100.05")).toEqual([
      { toDocumentId: bill, amount: "100.05" },
    ]);
    expect(await send()).toEqual([{ toDocumentId: bill, amount: "100.05" }]);
    expect(await send("100.06")).toEqual([
      { toDocumentId: bill, amount: null },
    ]);
  });
});

describe("U-4: the 0.05 tolerance does not block an unchanged total", () => {
  it("saves a 100.00 bill credited 100.04, and refuses a lower total", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit", {
      payable: "500.00",
      ...fromSource,
    });
    await link(credit, bill, "100.04");
    await expect(save(bill, "100.00")).resolves.toBeDefined();
    await expect(save(bill, "99.00")).rejects.toMatchObject({
      code: "total_below_committed",
    });
  });

  it("saves a 100.00 supplier credit linked 100.04 over two bills, and refuses a lower total", async () => {
    const a = await createDocument(db, org, "bill");
    const b = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit", fromSource);
    await link(credit, a, "60.00");
    await link(credit, b, "40.04");
    await expect(save(credit, "100.00")).resolves.toBeDefined();
    await expect(save(credit, "99.00")).rejects.toMatchObject({
      code: "total_below_committed",
    });
  });
});

describe("R-11: link and cap rules", () => {
  it("refuses a link amount with more decimals than the currency", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await expect(link(credit, invoice, "40.001")).rejects.toMatchObject({
      constructor: InvalidLinkError,
      code: "amount",
    });
    const yenInvoice = await createDocument(db, org, "invoice", {
      currencyCode: "JPY",
    });
    const yenCredit = await createDocument(db, org, "credit_note", {
      currencyCode: "JPY",
      status: "draft",
      number: null,
    });
    await expect(link(yenCredit, yenInvoice, "40.50")).rejects.toMatchObject({
      code: "amount",
    });
    await link(yenCredit, yenInvoice, "40.00");
  });

  it("takes no credit from a void credit note", async () => {
    const invoice = await createDocument(db, org, "invoice");
    const credit = await createDocument(db, org, "credit_note", {
      status: "void",
    });
    await expect(link(credit, invoice, "10.00")).rejects.toMatchObject({
      code: "void_document",
    });
  });

  it("names what remains when a credit goes over", async () => {
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await link(credit, a, "70.00");
    await expect(link(credit, b, "40.00")).rejects.toMatchObject({
      code: "over_credit",
      remaining: "30.00",
    });
  });

  it("counts a booked supplier credit, also when it is saved again", async () => {
    const bill = await createDocument(db, org, "bill");
    const credit = await createDocument(db, org, "supplier_credit");
    await link(credit, bill, "100.00");
    expect(await run((tx) => creditedAmount(tx, org, bill))).toBe("100.00");
    await save(credit, "100.00");
    expect(await run((tx) => creditedAmount(tx, org, bill))).toBe("100.00");
  });

  it("checks the credit note's own total at issue", async () => {
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    const credit = await draftCredit();
    await link(credit, a, "60.00");
    await link(credit, b, "40.00");
    await db
      .update(documentLinks)
      .set({ amount: "70.00" })
      .where(eq(documentLinks.toDocumentId, a));
    await expect(issue(credit)).rejects.toMatchObject({
      code: "over_credit",
      remaining: "100.00",
    });
  });
});

describe("lockDocuments", () => {
  it("returns the rows in the order asked and refuses a missing or foreign one", async () => {
    const a = await createDocument(db, org, "invoice");
    const b = await createDocument(db, org, "invoice");
    const rows = await run((tx) => lockDocuments(tx, org, [b, a]));
    expect(rows.map((r) => r.id)).toEqual([b, a]);
    const foreign = await createDocument(db, other, "invoice");
    await expect(
      run((tx) => lockDocuments(tx, org, [a, foreign])),
    ).rejects.toBeInstanceOf(DocumentNotFoundError);
  });

  it("U-6: orders the one statement by id", async () => {
    const original = PgSelectBase.prototype.for;
    const orderings: string[] = [];
    const dialect = new PgDialect();
    const spy = vi
      .spyOn(PgSelectBase.prototype, "for")
      .mockImplementation(function (
        this: { config: { orderBy?: SQL[] } },
        ...args: Parameters<typeof original>
      ) {
        for (const o of this.config.orderBy ?? []) {
          orderings.push(dialect.sqlToQuery(o).sql);
        }
        return original.apply(this as never, args);
      } as never);
    try {
      const a = await createDocument(db, org, "invoice");
      const b = await createDocument(db, org, "invoice");
      await run((tx) => lockDocuments(tx, org, [b, a]));
    } finally {
      spy.mockRestore();
    }
    expect(orderings).toEqual(['"document"."id" asc']);
  });
});

describe("U-6: lockWithLinks refuses a link added after the first read", () => {
  it("throws changed_elsewhere instead of locking a second time", async () => {
    const credit = await createDocument(db, org, "credit_note");
    const early = await createDocument(db, org, "invoice");
    const late = await createDocument(db, org, "invoice");
    await link(credit, early, "10.00");
    const original = PgSelectBase.prototype.for;
    let first = true;
    await run(async (tx) => {
      const spy = vi
        .spyOn(PgSelectBase.prototype, "for")
        .mockImplementation(function (
          this: object,
          ...args: Parameters<typeof original>
        ) {
          const query = original.apply(
            this as never,
            args,
          ) as PromiseLike<unknown>;
          if (!first) return query;
          first = false;
          // The link is written after the targets were read, before the lock is taken.
          return {
            then: (res: never, rej: never) =>
              tx
                .insert(documentLinks)
                .values({
                  orgId: org,
                  fromDocumentId: credit,
                  toDocumentId: late,
                  type: "credits",
                  amount: "10.00",
                })
                .then(() => query)
                .then(res, rej),
          };
        } as never);
      try {
        await expect(lockWithLinks(tx, org, credit)).rejects.toMatchObject({
          code: "changed_elsewhere",
        });
      } finally {
        spy.mockRestore();
      }
    });
  });
});
