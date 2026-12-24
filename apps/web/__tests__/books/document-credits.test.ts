import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documentLinks } from "@opentab/db/schema";
import {
  applyTransition,
  createDocumentLink,
  creditedAmount,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  lockDocuments,
  restoreDocument,
  saveDocumentContent,
  softDeleteDocument,
} from "@/lib/books";
import { asApp, addLine, createDocument, createOrg } from "./writer-fixtures";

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
    saveDocumentContent(tx, {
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

describe("a saved total keeps covering what is committed", () => {
  it("refuses an invoice total below what issued credits took", async () => {
    const invoice = await createDocument(db, org, "invoice", {
      status: "draft",
      number: null,
    });
    const a = await draftCredit();
    await link(a, invoice, "60.00");
    await issue(a);
    await expect(save(invoice, "50.00")).rejects.toMatchObject({
      constructor: InvalidContentError,
      code: "total_below_committed",
      minimum: "60.00",
    });
    await expect(save(invoice, "60.00")).resolves.toBeDefined();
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
});
