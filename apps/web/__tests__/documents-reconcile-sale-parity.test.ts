import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  CREDIT_NOTE_STATUS,
  INVOICE_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import {
  saleRow,
  seedCreditNote,
  seedInvoice,
  seedOrg,
} from "./helpers/documents-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import { identityOfRow, reconcileDocument } from "@/lib/documents";
import { matchIssuedCreditNote } from "@/lib/documents/match-credit-note";
import { matchIssuedInvoice } from "@/lib/documents/match-invoice";

// The old sale matchers and the new decision answer the same on the same
// fixture, branch by branch. The last block lists what changed on purpose.

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

type Old =
  | { kind: "none" }
  | { kind: "linked"; target: { id: string } }
  | { kind: "linked"; creditNoteId: string }
  | { kind: "number_conflict" | "possible_duplicate"; target: { id: string } }
  | { kind: "number_conflict" | "possible_duplicate"; creditNoteId: string };

const oldId = (m: Old) =>
  "creditNoteId" in m ? m.creditNoteId : "target" in m ? m.target.id : null;

/** Old answer mapped to the new vocabulary, with the same document id. */
async function both(row: InboundDocument, creditNote = false) {
  const old = (
    creditNote
      ? await matchIssuedCreditNote(orgId, row, "GR")
      : await matchIssuedInvoice(orgId, row, "GR")
  ) as Old;
  const next = await reconcileDocument(orgId, identityOfRow(row));
  return { old, next };
}

function expectSame({ old, next }: Awaited<ReturnType<typeof both>>) {
  if (old.kind === "none") return expect(next).toEqual({ kind: "new" });
  if (old.kind === "linked") {
    return expect(next).toMatchObject({
      kind: "link",
      target: { id: oldId(old) },
      via: "number_amount",
    });
  }
  return expect(next).toMatchObject({
    kind: "review",
    reason:
      old.kind === "possible_duplicate"
        ? "number_missing"
        : expect.stringMatching(/^(values_differ|cancelled)$/),
    candidates: [{ id: oldId(old) }],
  });
}

const withPayload = {
  rawPayloadJson: {
    invoiceHeader: { aa: "0040" },
    invoiceSummary: { totalWithheldAmount: "10.00" },
  },
};
const noNumber = {
  documentNumber: null,
  documentNumberNormalized: null,
  bareNumber: null,
};
const letters = {
  documentNumber: "ABC",
  documentNumberNormalized: "ABC",
  bareNumber: "ABC",
};

beforeAll(async () => {
  const ctx = await createTestDb();
  dbHolder.current = ctx.db;
  teardown = ctx.teardown;
});
afterAll(async () => {
  await teardown();
});
beforeEach(async () => {
  orgId = await seedOrg(db(), `sale-parity-${++slug}`);
});

describe("parity with matchIssuedInvoice", () => {
  const cases: {
    name: string;
    old: Old["kind"];
    invoice?: Parameters<typeof seedInvoice>[2];
    row?: Parameters<typeof saleRow>[2];
  }[] = [
    { name: "same number, client, total, VAT", old: "linked" },
    {
      name: "the bare number of the record equals the invoice number",
      old: "linked",
      invoice: { invoiceNumber: "0040" },
      row: withPayload,
    },
    {
      name: "the invoice holds the total after withholding",
      old: "linked",
      invoice: { total: "114.00", taxAmount: "24.00" },
      row: { ...withPayload, withheldAmount: "10.00" },
    },
    {
      name: "no tax ID on either side, number exact",
      old: "linked",
      invoice: { contactVatNumber: null },
      row: { counterpartyTaxId: null },
    },
    {
      name: "a record with no VAT stated",
      old: "linked",
      invoice: { taxAmount: "30.00" },
      row: { bookedVat: null },
    },
    {
      name: "same number, cancelled invoice",
      old: "number_conflict",
      invoice: { status: INVOICE_STATUS.CANCELLED },
    },
    {
      name: "same number, another client",
      old: "number_conflict",
      invoice: { contactVatNumber: "111111111" },
    },
    {
      name: "same number, no tax ID on the record",
      old: "number_conflict",
      row: { counterpartyTaxId: null },
    },
    {
      name: "same number, another total",
      old: "number_conflict",
      invoice: { total: "130.00" },
    },
    {
      name: "same number, another VAT",
      old: "number_conflict",
      invoice: { taxAmount: "10.00" },
    },
    {
      name: "same number, years apart, another total",
      old: "number_conflict",
      invoice: { total: "130.00", issueDate: "2020-01-01" },
    },
    {
      name: "number with no digits, another client",
      old: "number_conflict",
      invoice: { invoiceNumber: "ABC", contactVatNumber: "111111111" },
      row: letters,
    },
    {
      name: "number with no digits, older than 7 days, equal values",
      old: "linked",
      invoice: { invoiceNumber: "ABC", issueDate: "2020-01-01" },
      row: letters,
    },
    {
      name: "record without a number, same client and total, 3 days",
      old: "possible_duplicate",
      invoice: { issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "record without a number, 7 days",
      old: "possible_duplicate",
      invoice: { issueDate: "2026-03-17" },
      row: noNumber,
    },
    {
      name: "record without a number, 8 days",
      old: "none",
      invoice: { issueDate: "2026-03-18" },
      row: noNumber,
    },
    {
      name: "invoice without a number, record with one",
      old: "possible_duplicate",
      invoice: { invoiceNumber: null, issueDate: "2026-03-13" },
    },
    {
      name: "number missing, another total",
      old: "none",
      invoice: { total: "130.00", issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "number missing and no tax ID",
      old: "none",
      invoice: { contactVatNumber: null, issueDate: "2026-03-10" },
      row: { ...noNumber, counterpartyTaxId: null },
    },
    {
      name: "another number, same client, same total",
      old: "none",
      invoice: { invoiceNumber: "B 0041" },
    },
  ];

  it.each(cases)("$name", async (c) => {
    const i = await seedInvoice(db(), orgId, c.invoice);
    const row = await saleRow(db(), orgId, c.row);
    const answer = await both(row);
    expect(answer.old.kind).toBe(c.old);
    if (c.old !== "none") expect(oldId(answer.old)).toBe(i.id);
    expectSame(answer);
  });
});

describe("parity with matchIssuedCreditNote", () => {
  const cases: {
    name: string;
    old: Old["kind"];
    credit?: Parameters<typeof seedCreditNote>[2];
    row?: Parameters<typeof saleRow>[2];
  }[] = [
    { name: "same number, client, total", old: "linked" },
    {
      name: "the number written with other separators",
      old: "linked",
      credit: { creditNoteNumber: "A-0040" },
    },
    {
      name: "the credit note holds the total after withholding",
      old: "linked",
      credit: { total: "114.00" },
      row: { ...withPayload, withheldAmount: "10.00" },
    },
    {
      name: "same number, another total",
      old: "number_conflict",
      credit: { total: "99.00" },
    },
    {
      name: "same number, another client",
      old: "number_conflict",
      credit: { contactVatNumber: "111111111" },
    },
    {
      name: "same number, cancelled own credit note",
      old: "number_conflict",
      credit: { status: CREDIT_NOTE_STATUS.CANCELLED },
    },
    {
      name: "same number, cancelled external credit note",
      old: "none",
      credit: { status: CREDIT_NOTE_STATUS.CANCELLED, origin: "external" },
    },
    {
      name: "number with no digits, another client",
      old: "number_conflict",
      credit: { creditNoteNumber: "ABC", contactVatNumber: "111111111" },
      row: letters,
    },
    {
      name: "record without a number, same client and total, 3 days",
      old: "possible_duplicate",
      credit: { issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "record without a number, 8 days",
      old: "none",
      credit: { issueDate: "2026-03-18" },
      row: noNumber,
    },
    {
      name: "credit note without a number, record with one",
      old: "possible_duplicate",
      credit: { creditNoteNumber: null, issueDate: "2026-03-13" },
    },
  ];

  it.each(cases)("$name", async (c) => {
    const n = await seedCreditNote(db(), orgId, c.credit);
    const row = await saleRow(db(), orgId, { kind: "credit_note", ...c.row });
    const answer = await both(row, true);
    expect(answer.old.kind).toBe(c.old);
    if (c.old !== "none") expect(oldId(answer.old)).toBe(n.id);
    expectSame(answer);
  });
});

describe("what changed on purpose", () => {
  it("a credit note of another VAT is a review now; it linked before", async () => {
    const n = await seedCreditNote(db(), orgId, { taxAmount: "10.00" });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const { old, next } = await both(row, true);
    expect(old).toMatchObject({ kind: "linked", creditNoteId: n.id });
    expect(next).toMatchObject({ kind: "review", reason: "values_differ" });
  });

  it("a credit note stored with a negative total links; it was a number conflict", async () => {
    const n = await seedCreditNote(db(), orgId, {
      total: "-124.00",
      taxAmount: "-24.00",
    });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const { old, next } = await both(row, true);
    expect(old).toMatchObject({ kind: "number_conflict", creditNoteId: n.id });
    expect(next).toMatchObject({ kind: "link", target: { id: n.id } });
  });

  it("a record without a number and another currency is new; it was a possible duplicate", async () => {
    await seedInvoice(db(), orgId, {
      currencyCode: "USD",
      issueDate: "2026-03-13",
    });
    const row = await saleRow(db(), orgId, noNumber);
    const { old, next } = await both(row);
    expect(old.kind).toBe("possible_duplicate");
    expect(next).toEqual({ kind: "new" });
  });

  it("a cancelled own credit note next to a live equal one: the live one links", async () => {
    await seedCreditNote(db(), orgId, { status: CREDIT_NOTE_STATUS.CANCELLED });
    await seedCreditNote(db(), orgId, { creditNoteNumber: "A-0040" });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const { old, next } = await both(row, true);
    expect(old.kind).toBe("number_conflict");
    expect(next.kind).toBe("link");
  });

  it("an invoice of another currency is a review; the currency was not compared", async () => {
    const i = await seedInvoice(db(), orgId, { currencyCode: "USD" });
    const row = await saleRow(db(), orgId);
    const { old, next } = await both(row);
    expect(old).toMatchObject({ kind: "linked", target: { id: i.id } });
    expect(next).toMatchObject({ kind: "review", reason: "values_differ" });
  });
});
