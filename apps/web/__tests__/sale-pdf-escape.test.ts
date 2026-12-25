import { describe, expect, it } from "vitest";
import { renderInvoiceDataHtml } from "@/components/invoicing/invoice-pdf-template";
import { renderCreditNoteDataHtml } from "@/components/invoicing/credit-note-pdf-template";
import type { SalePdfData } from "@/lib/invoicing/sale-pdf-data";
import type { Organisation } from "@opentab/db/schema";

const X = `<img src=x onerror=1>"'&`;
const ESCAPED = "&lt;img src=x onerror=1&gt;&quot;'&amp;";

const FIELDS: [string, (d: SalePdfData) => void][] = [
  ["number", (d) => (d.number = X)],
  ["issueDate", (d) => (d.issueDate = X)],
  ["dueDate", (d) => (d.dueDate = X)], // credit note: not printed
  ["currencyCode", (d) => (d.currencyCode = X)],
  ["exchangeRate", (d) => (d.exchangeRate = X)],
  ["party.name", (d) => (d.party.name = X)],
  ["party.email", (d) => (d.party.email = X)],
  ["party.taxId", (d) => (d.party.taxId = X)],
  ["party.address", (d) => (d.party.address = X)],
  ["reason", (d) => (d.reason = X)],
  ["reasonNote", (d) => (d.reasonNote = X)],
  ["notes", (d) => (d.notes = X)],
  ["terms", (d) => (d.terms = X)],
  ["voidReason", (d) => (d.voidReason = X)],
  ["creditedNumber", (d) => (d.creditedNumber = X)],
  ["line.name", (d) => (d.lines[0].name = X)],
  ["line.description", (d) => (d.lines[0].description = X)],
  ["line.quantity", (d) => (d.lines[0].quantity = X)],
  ["line.unit", (d) => (d.lines[0].unit = X)],
  ["line.unitPrice", (d) => (d.lines[0].unitPrice = X)],
  ["line.tax", (d) => (d.lines[0].tax = X)],
  ["line.total", (d) => (d.lines[0].total = X)],
  ["vatRates.label", (d) => (d.vatRates[0].label = X)],
  ["vatRates.base", (d) => (d.vatRates[1].base = X)],
  ["vatRates.amount", (d) => (d.vatRates[1].amount = X)],
  ["totals.subtotal", (d) => (d.totals.subtotal = X)],
  ["totals.tax", (d) => (d.totals.tax = X)],
  ["totals.total", (d) => (d.totals.total = X)],
  ["totals.withholding", (d) => (d.totals.withholding = X)],
  ["totals.otherTaxes", (d) => (d.totals.otherTaxes = X)],
  ["totals.payable", (d) => (d.totals.payable = X)],
];

const base = (): SalePdfData => ({
  id: "11111111-1111-1111-1111-111111111111",
  state: "void",
  number: "N-1",
  issueDate: "2026-01-01",
  dueDate: "2026-02-01",
  currencyCode: "EUR",
  exchangeRate: "1.08",
  pricesIncludeTax: true,
  party: { name: "A", email: "a@b.c", taxId: "1", address: "x" },
  reason: "r",
  reasonNote: "rn",
  notes: "n",
  terms: "t",
  voidReason: "v",
  creditedNumber: "I-1",
  lines: [
    {
      name: "l",
      description: "d",
      quantity: "1",
      unit: "u",
      unitPrice: "1.00",
      tax: "24.00%",
      total: "1.00",
    },
  ],
  vatRates: [
    { label: "24.00%", base: "1.00", amount: "0.24" },
    { label: "13.00%", base: "1.00", amount: "0.13" },
  ],
  totals: {
    subtotal: "1.00",
    tax: "0.37",
    total: "1.37",
    withholding: "0.20",
    otherTaxes: "0.10",
    payable: "1.27",
  },
});

/** Fields a layout does not print. */
const NOT_PRINTED = {
  invoice: ["reason", "reasonNote", "creditedNumber"],
  "credit note": ["dueDate", "terms"],
};

const org = { name: "Org", taxId: null } as unknown as Organisation;

describe.each([
  ["invoice", renderInvoiceDataHtml],
  ["credit note", renderCreditNoteDataHtml],
] as const)("the %s PDF escapes every stored text", (kind, render) => {
  it.each(FIELDS)("%s", (name, set) => {
    const data = base();
    set(data);
    const html = render({ data, org, footer: [] });
    expect(html).not.toContain("<img");
    expect(html).not.toContain(X);
    if (!NOT_PRINTED[kind].includes(name)) expect(html).toContain(ESCAPED);
  });
});
