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

// What the engine decides for a stored sale row, branch by branch. The last
// block pins the cases decided differently from the matchers it replaced.

const db = () => dbHolder.current;
let teardown: () => Promise<void>;
let orgId: string;
let slug = 0;

type Expected = "none" | "linked" | "number_conflict" | "possible_duplicate";

const decide = (row: InboundDocument) =>
  reconcileDocument(orgId, identityOfRow(row));

function expectDecision(
  expected: Expected,
  next: Awaited<ReturnType<typeof decide>>,
  id?: string,
) {
  if (expected === "none") {
    expect(next).toEqual({ kind: "new" });
  } else if (expected === "linked") {
    expect(next).toMatchObject({
      kind: "link",
      target: { id },
      via: "number_amount",
    });
  } else {
    expect(next).toMatchObject({
      kind: "review",
      reason:
        expected === "possible_duplicate"
          ? "number_missing"
          : expect.stringMatching(/^(values_differ|cancelled)$/),
      candidates: [{ id }],
    });
  }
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
  orgId = await seedOrg(db(), `sale-cases-${++slug}`);
});

describe("the decision for a sale invoice", () => {
  const cases: {
    name: string;
    expected: Expected;
    invoice?: Parameters<typeof seedInvoice>[2];
    row?: Parameters<typeof saleRow>[2];
  }[] = [
    { name: "same number, client, total, VAT", expected: "linked" },
    {
      name: "the bare number of the record equals the invoice number",
      expected: "linked",
      invoice: { invoiceNumber: "0040" },
      row: withPayload,
    },
    {
      name: "the invoice holds the total after withholding",
      expected: "linked",
      invoice: { total: "114.00", taxAmount: "24.00" },
      row: { ...withPayload, withheldAmount: "10.00" },
    },
    {
      name: "no tax ID on either side, number exact",
      expected: "linked",
      invoice: { contactVatNumber: null },
      row: { counterpartyTaxId: null },
    },
    {
      name: "a record with no VAT stated",
      expected: "linked",
      invoice: { taxAmount: "30.00" },
      row: { bookedVat: null },
    },
    {
      name: "same number, cancelled invoice",
      expected: "number_conflict",
      invoice: { status: INVOICE_STATUS.CANCELLED },
    },
    {
      name: "same number, another client",
      expected: "number_conflict",
      invoice: { contactVatNumber: "111111111" },
    },
    {
      name: "same number, no tax ID on the record",
      expected: "number_conflict",
      row: { counterpartyTaxId: null },
    },
    {
      name: "same number, another total",
      expected: "number_conflict",
      invoice: { total: "130.00" },
    },
    {
      name: "same number, another VAT",
      expected: "number_conflict",
      invoice: { taxAmount: "10.00" },
    },
    {
      name: "same number, years apart, another total",
      expected: "number_conflict",
      invoice: { total: "130.00", issueDate: "2020-01-01" },
    },
    {
      name: "number with no digits, another client",
      expected: "number_conflict",
      invoice: { invoiceNumber: "ABC", contactVatNumber: "111111111" },
      row: letters,
    },
    {
      name: "number with no digits, older than 7 days, equal values",
      expected: "linked",
      invoice: { invoiceNumber: "ABC", issueDate: "2020-01-01" },
      row: letters,
    },
    {
      name: "record without a number, same client and total, 3 days",
      expected: "possible_duplicate",
      invoice: { issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "record without a number, 7 days",
      expected: "possible_duplicate",
      invoice: { issueDate: "2026-03-17" },
      row: noNumber,
    },
    {
      name: "record without a number, 8 days",
      expected: "none",
      invoice: { issueDate: "2026-03-18" },
      row: noNumber,
    },
    {
      name: "invoice without a number, record with one",
      expected: "possible_duplicate",
      invoice: { invoiceNumber: null, issueDate: "2026-03-13" },
    },
    {
      name: "number missing, another total",
      expected: "none",
      invoice: { total: "130.00", issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "number missing and no tax ID",
      expected: "none",
      invoice: { contactVatNumber: null, issueDate: "2026-03-10" },
      row: { ...noNumber, counterpartyTaxId: null },
    },
    {
      name: "another number, same client, same total",
      expected: "none",
      invoice: { invoiceNumber: "B 0041" },
    },
  ];

  it.each(cases)("$name", async (c) => {
    const i = await seedInvoice(db(), orgId, c.invoice);
    const row = await saleRow(db(), orgId, c.row);
    expectDecision(c.expected, await decide(row), i.id);
  });
});

describe("the decision for a sale credit note", () => {
  const cases: {
    name: string;
    expected: Expected;
    credit?: Parameters<typeof seedCreditNote>[2];
    row?: Parameters<typeof saleRow>[2];
  }[] = [
    { name: "same number, client, total", expected: "linked" },
    {
      name: "the number written with other separators",
      expected: "linked",
      credit: { creditNoteNumber: "A-0040" },
    },
    {
      name: "the credit note holds the total after withholding",
      expected: "linked",
      credit: { total: "114.00" },
      row: { ...withPayload, withheldAmount: "10.00" },
    },
    {
      name: "same number, another total",
      expected: "number_conflict",
      credit: { total: "99.00" },
    },
    {
      name: "same number, another client",
      expected: "number_conflict",
      credit: { contactVatNumber: "111111111" },
    },
    {
      name: "same number, cancelled own credit note",
      expected: "number_conflict",
      credit: { status: CREDIT_NOTE_STATUS.CANCELLED },
    },
    {
      name: "same number, cancelled external credit note",
      expected: "none",
      credit: { status: CREDIT_NOTE_STATUS.CANCELLED, origin: "external" },
    },
    {
      name: "number with no digits, another client",
      expected: "number_conflict",
      credit: { creditNoteNumber: "ABC", contactVatNumber: "111111111" },
      row: letters,
    },
    {
      name: "record without a number, same client and total, 3 days",
      expected: "possible_duplicate",
      credit: { issueDate: "2026-03-13" },
      row: noNumber,
    },
    {
      name: "record without a number, 8 days",
      expected: "none",
      credit: { issueDate: "2026-03-18" },
      row: noNumber,
    },
    {
      name: "credit note without a number, record with one",
      expected: "possible_duplicate",
      credit: { creditNoteNumber: null, issueDate: "2026-03-13" },
    },
  ];

  it.each(cases)("$name", async (c) => {
    const n = await seedCreditNote(db(), orgId, c.credit);
    const row = await saleRow(db(), orgId, { kind: "credit_note", ...c.row });
    expectDecision(c.expected, await decide(row), n.id);
  });
});

describe("sale cases with a changed rule", () => {
  it("a credit note of another VAT is a review", async () => {
    await seedCreditNote(db(), orgId, { taxAmount: "10.00" });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const next = await decide(row);
    expect(next).toMatchObject({ kind: "review", reason: "values_differ" });
  });

  it("a credit note stored with a negative total links", async () => {
    const n = await seedCreditNote(db(), orgId, {
      total: "-124.00",
      taxAmount: "-24.00",
    });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const next = await decide(row);
    expect(next).toMatchObject({ kind: "link", target: { id: n.id } });
  });

  it("a record without a number and another currency is new", async () => {
    await seedInvoice(db(), orgId, {
      currencyCode: "USD",
      issueDate: "2026-03-13",
    });
    const row = await saleRow(db(), orgId, noNumber);
    const next = await decide(row);
    expect(next).toEqual({ kind: "new" });
  });

  it("a cancelled own credit note next to a live equal one: the live one links", async () => {
    await seedCreditNote(db(), orgId, { status: CREDIT_NOTE_STATUS.CANCELLED });
    await seedCreditNote(db(), orgId, { creditNoteNumber: "A-0040" });
    const row = await saleRow(db(), orgId, { kind: "credit_note" });
    const next = await decide(row);
    expect(next.kind).toBe("link");
  });

  it("an invoice of another currency is a review, the currency is compared", async () => {
    await seedInvoice(db(), orgId, { currencyCode: "USD" });
    const row = await saleRow(db(), orgId);
    const next = await decide(row);
    expect(next).toMatchObject({ kind: "review", reason: "values_differ" });
  });
});
