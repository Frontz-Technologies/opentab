import type { Invoice, InvoiceItem, Organisation } from "@opentab/db/schema";
import type { SalePdfData } from "@/lib/invoicing/sale-pdf-data";
import {
  extraDetails,
  escapeHtml,
  itemRows,
  partyHtml,
  totalRows,
  watermark,
} from "./sale-pdf-parts";

interface PdfBlocks {
  footer: string[];
}

interface InvoicePdfTemplateProps {
  invoice: Invoice;
  items: InvoiceItem[];
  org: Organisation;
  pdfBlocks?: PdfBlocks;
}

/** The invoice of the old tables, as the data the layout prints. */
export function oldInvoiceData(
  invoice: Invoice,
  items: InvoiceItem[],
): SalePdfData {
  return {
    id: invoice.id,
    state: invoice.invoiceNumber === null ? "draft" : "issued",
    number: invoice.invoiceNumber,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    currencyCode: invoice.currencyCode,
    exchangeRate: null,
    pricesIncludeTax: false,
    party: {
      name: invoice.contactName,
      email: invoice.contactEmail,
      taxId: invoice.contactVatNumber,
      address: invoice.contactAddress,
    },
    reason: null,
    reasonNote: null,
    notes: invoice.notes,
    terms: invoice.terms,
    voidReason: null,
    creditedNumber: null,
    lines: items.map((i) => ({
      name: i.name,
      description: i.description,
      quantity: i.quantity,
      unit: i.unit,
      unitPrice: i.unitPrice,
      tax: `${i.taxRate}%`,
      total: i.lineTotal,
    })),
    vatRates: [],
    totals: {
      subtotal: invoice.subtotal,
      tax: invoice.taxAmount,
      total: invoice.total,
      withholding: "0.00",
      otherTaxes: "0.00",
      payable: invoice.total,
    },
  };
}

export function renderInvoicePdfHtml({
  invoice,
  items,
  org,
  pdfBlocks,
}: InvoicePdfTemplateProps): string {
  return renderInvoiceDataHtml({
    data: oldInvoiceData(invoice, items),
    org,
    footer: pdfBlocks?.footer ?? [],
  });
}

export function renderInvoiceDataHtml({
  data,
  org,
  footer,
}: {
  data: SalePdfData;
  org: Organisation;
  footer: string[];
}): string {
  const footerBlocks = footer.join("\n");
  const rows = totalRows(data);
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1a1a2e; margin: 0; padding: 40px; }
    .header { display: flex; justify-content: space-between; margin-bottom: 40px; }
    .header-left h1 { margin: 0; color: #10b981; font-size: 28px; }
    .header-left p { margin: 4px 0; color: #6b7280; font-size: 13px; }
    .header-right { text-align: right; }
    .header-right h2 { margin: 0; font-size: 24px; color: #1a1a2e; }
    .details { display: flex; justify-content: space-between; margin-bottom: 30px; }
    .details-section h3 { margin: 0 0 8px; font-size: 11px; text-transform: uppercase; color: #6b7280; letter-spacing: 0.05em; }
    .details-section p { margin: 2px 0; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    th { text-align: left; padding: 10px 8px; background: #f3f4f6; font-size: 11px; text-transform: uppercase; color: #6b7280; letter-spacing: 0.05em; }
    th:nth-child(n+2) { text-align: right; }
    .totals { display: flex; justify-content: flex-end; }
    .totals-table { width: 250px; }
    .totals-table tr td { padding: 4px 0; font-size: 14px; }
    .totals-table tr td:last-child { text-align: right; font-family: monospace; }
    .totals-table .total-row td { font-weight: 700; font-size: 16px; border-top: 2px solid #1a1a2e; padding-top: 8px; }
    .notes { margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb; }
    .notes h3 { font-size: 11px; text-transform: uppercase; color: #6b7280; margin: 0 0 4px; }
    .notes p { font-size: 12px; color: #374151; white-space: pre-wrap; }
    .mydata-stamp { background: #f3f4f6; border-radius: 6px; padding: 8px 12px; display: inline-block; margin-top: 4px; }
    .mydata-stamp .mark-label { font-size: 10px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.05em; }
    .mydata-stamp .mark-number { font-family: monospace; font-size: 14px; color: #1a1a2e; font-weight: 600; }
    .mydata-footer { margin-top: 30px; display: flex; justify-content: flex-end; align-items: flex-end; gap: 12px; }
    .mydata-footer .qr-label { font-size: 9px; color: #6b7280; display: block; text-align: center; margin-top: 4px; }
    .draft-watermark { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%) rotate(-30deg); font-size: 200px; font-weight: 800; color: rgba(16, 185, 129, 0.08); letter-spacing: 0.1em; pointer-events: none; user-select: none; z-index: 0; }
  </style>
</head>
<body>
  ${watermark(data)}
  <div class="header">
    <div class="header-left">
      <h1>${escapeHtml(org.name)}</h1>
      ${org.taxId ? `<p>VAT: ${escapeHtml(org.taxId)}</p>` : ""}
      ${org.addressLine1 ? `<p>${escapeHtml(org.addressLine1)}</p>` : ""}
      ${org.city ? `<p>${escapeHtml(org.city)} ${escapeHtml(org.postalCode ?? "")}</p>` : ""}
      ${org.phone ? `<p>${escapeHtml(org.phone)}</p>` : ""}
      ${org.email ? `<p>${escapeHtml(org.email)}</p>` : ""}
    </div>
    <div class="header-right">
      <h2>INVOICE</h2>
      <p style="font-family: monospace; font-size: 16px;">${data.number === null ? `Draft #${escapeHtml(data.id.slice(0, 8))}` : escapeHtml(data.number)}</p>
    </div>
  </div>

  <div class="details">
    <div class="details-section">
      <h3>Bill To</h3>
      ${partyHtml(data)}
    </div>
    <div class="details-section" style="text-align: right;">
      <h3>Invoice Details</h3>
      <p>Issue Date: ${escapeHtml(data.issueDate)}</p>
      ${data.dueDate ? `<p>Due Date: ${escapeHtml(data.dueDate)}</p>` : ""}
      <p>Currency: ${escapeHtml(data.currencyCode)}</p>
      ${extraDetails(data)}
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Description</th>
        <th>Qty</th>
        <th>Unit Price</th>
        <th>Tax</th>
        <th>Total</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows(data)}
    </tbody>
  </table>

  <div class="totals">
    <table class="totals-table">
      <tr><td>Subtotal</td><td>${escapeHtml(data.totals.subtotal)}</td></tr>
      ${rows.perRate}
      <tr><td>Tax</td><td>${escapeHtml(data.totals.tax)}</td></tr>
      <tr class="total-row"><td>Total</td><td>${escapeHtml(data.currencyCode)} ${escapeHtml(data.totals.total)}</td></tr>
      ${rows.after}
    </table>
  </div>

  ${
    data.notes || data.terms
      ? `<div class="notes">
    ${data.notes ? `<h3>Notes</h3><p>${escapeHtml(data.notes)}</p>` : ""}
    ${data.terms ? `<h3>Terms &amp; Conditions</h3><p>${escapeHtml(data.terms)}</p>` : ""}
  </div>`
      : ""
  }

  ${footerBlocks}
</body>
</html>`;
}
