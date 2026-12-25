import { describe, expect, it } from "vitest";
import { renderCreditNotePdfHtml } from "../components/invoicing/credit-note-pdf-template";
import { renderInvoicePdfHtml } from "../components/invoicing/invoice-pdf-template";

const RAW = `<b title="x">&`;
const ESCAPED = "&lt;b title=&quot;x&quot;&gt;&amp;";

const line = {
  name: RAW,
  description: RAW,
  unit: RAW,
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24",
  lineTotal: "124.00",
};
const head = {
  issueDate: "2026-03-10",
  contactName: "Client",
  currencyCode: "EUR",
  subtotal: "100.00",
  taxAmount: "24.00",
  total: "124.00",
};
const org = { name: "Org" };

describe("text of a line in the PDF", () => {
  it.each([
    [
      "invoice",
      () =>
        renderInvoicePdfHtml({
          invoice: { ...head, invoiceNumber: "INV-1" },
          items: [line],
          org,
        } as never),
    ],
    [
      "credit note",
      () =>
        renderCreditNotePdfHtml({
          creditNote: { ...head, creditNoteNumber: "CN-1", reason: "return" },
          items: [line],
          org,
        } as never),
    ],
  ])("%s: name, description and unit are printed as typed", (_, render) => {
    const html = render();
    expect(html).not.toContain(RAW);
    expect(html.split(ESCAPED)).toHaveLength(4); // three times
  });
});
