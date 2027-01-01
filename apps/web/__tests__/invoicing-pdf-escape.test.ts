import { describe, expect, it } from "vitest";
import { renderCreditNoteDataHtml } from "@/lib/invoicing/pdf-template/credit-note-pdf-template";
import { renderInvoiceDataHtml } from "@/lib/invoicing/pdf-template/invoice-pdf-template";

const RAW = `<b title="x">&`;
const ESCAPED = "&lt;b title=&quot;x&quot;&gt;&amp;";

const data = {
  number: "N-1",
  state: "issued",
  issueDate: "2026-03-10",
  dueDate: null,
  currencyCode: "EUR",
  exchangeRate: null,
  party: { name: "Client", email: null, taxId: null, address: null },
  creditedNumbers: [],
  lines: [
    {
      name: RAW,
      description: RAW,
      unit: RAW,
      quantity: "1",
      unitPrice: "100.00",
      tax: "24%",
      taxNote: null,
      total: "100.00",
    },
  ],
  vatRates: [],
  totals: {
    subtotal: "100.00",
    tax: "24.00",
    total: "124.00",
    withholding: "0.00",
    otherTaxes: "0.00",
    payable: "124.00",
  },
};

describe("text of a line in the PDF", () => {
  it.each([
    ["invoice", renderInvoiceDataHtml],
    ["credit note", renderCreditNoteDataHtml],
  ])("%s: name, description and unit are printed as typed", (_, render) => {
    const html = render({ data, org: { name: "Org" }, footer: [] } as never);
    expect(html).not.toContain(RAW);
    expect(html.split(ESCAPED)).toHaveLength(4); // three times
  });
});
