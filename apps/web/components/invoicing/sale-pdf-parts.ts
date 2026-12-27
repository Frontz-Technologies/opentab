import { Money } from "@/lib/books";
import type { SalePdfData } from "@/lib/invoicing";

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CELL =
  "padding: 8px; border-bottom: 1px solid #e5e7eb; text-align: right;";

export function itemRows(data: SalePdfData): string {
  return data.lines
    .map(
      (l) => `
    <tr>
      <td style="padding: 8px; border-bottom: 1px solid #e5e7eb;">
        <strong>${escapeHtml(l.name)}</strong>
        ${l.description ? `<br/><span style="color: #6b7280; font-size: 12px;">${escapeHtml(l.description)}</span>` : ""}
        ${l.taxNote ? `<br/><span style="color: #6b7280; font-size: 12px;">${escapeHtml(l.taxNote)}</span>` : ""}
      </td>
      <td style="${CELL}">${escapeHtml(l.quantity)} ${escapeHtml(l.unit ?? "")}</td>
      <td style="${CELL}">${escapeHtml(l.unitPrice)}</td>
      <td style="${CELL}">${escapeHtml(l.tax)}</td>
      <td style="${CELL} font-weight: 600;">${escapeHtml(l.total)}</td>
    </tr>`,
    )
    .join("\n");
}

export function partyHtml(data: SalePdfData): string {
  const p = data.party;
  return `<p><strong>${escapeHtml(p.name)}</strong></p>
      ${p.email ? `<p>${escapeHtml(p.email)}</p>` : ""}
      ${p.taxId ? `<p>VAT: ${escapeHtml(p.taxId)}</p>` : ""}
      ${p.address ? `<p>${escapeHtml(p.address)}</p>` : ""}`;
}

/** The details a plain invoice does not have: foreign currency rate, price basis, void reason. */
export function extraDetails(data: SalePdfData): string {
  return [
    data.exchangeRate
      ? `<p>Exchange rate: ${escapeHtml(data.exchangeRate)}</p>`
      : "",
    data.pricesIncludeTax ? `<p>Prices include tax</p>` : "",
    data.state === "void"
      ? `<p>VOID${data.voidReason ? `: ${escapeHtml(data.voidReason)}` : ""}</p>`
      : "",
  ].join("");
}

/**
 * VAT per rate before the tax row; withholding, other taxes and the payable
 * amount after the total, only when they apply. A credit note shows them with
 * the sign of its total: negative, and the withholding the other way.
 */
export function totalRows(data: SalePdfData, credit = false) {
  const t = data.totals;
  const row = (label: string, value: string, cls = "") =>
    `<tr${cls ? ` class="${cls}"` : ""}><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`;
  const nonZero = (x: string) => !new Money(x).isZero();
  return {
    perRate:
      data.vatRates.length > 1
        ? data.vatRates
            .map((r) => row(`VAT ${r.label} on ${r.base}`, r.amount))
            .join("")
        : "",
    after: [
      nonZero(t.withholding)
        ? row("Withholding", `${credit ? "+" : "-"}${t.withholding}`)
        : "",
      nonZero(t.otherTaxes)
        ? row("Other taxes", `${credit ? "-" : ""}${t.otherTaxes}`)
        : "",
      new Money(t.payable).eq(t.total)
        ? ""
        : row(
            "Amount payable",
            `${data.currencyCode} ${credit ? "-" : ""}${t.payable}`,
            "total-row",
          ),
    ].join(""),
  };
}

/** The mark of a draft or void document. */
export function watermark(data: SalePdfData): string {
  if (data.state === "draft") return `<div class="draft-watermark">DRAFT</div>`;
  if (data.state === "void") {
    return `<div class="draft-watermark" style="color: rgba(179, 38, 30, 0.1);">VOID</div>`;
  }
  return "";
}
