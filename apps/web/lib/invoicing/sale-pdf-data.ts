import type { Db } from "@opentab/db";
import {
  linksOf,
  Money,
  storedDocument,
  sumAmounts,
  taxBreakdownOf,
  unitWord,
  type Kind,
} from "@/lib/books";
import { vatExemptionByCode } from "@/lib/books/client";

interface SalePdfLine {
  name: string;
  description: string | null;
  quantity: string;
  unit: string | null;
  unitPrice: string;
  /** The VAT rate. */
  tax: string;
  /** Why the line has no VAT; null when it has some. */
  taxNote: string | null;
  total: string;
}

/** What a sale PDF prints. Every figure is a stored one; only a price with tax adds its tax to the line total. */
export interface SalePdfData {
  id: string;
  state: "draft" | "issued" | "void";
  number: string | null;
  issueDate: string;
  dueDate: string | null;
  currencyCode: string;
  /** Only a rate other than 1. */
  exchangeRate: string | null;
  pricesIncludeTax: boolean;
  party: {
    name: string;
    email: string | null;
    taxId: string | null;
    address: string | null;
  };
  reason: string | null;
  reasonNote: string | null;
  notes: string | null;
  terms: string | null;
  voidReason: string | null;
  /** Numbers of the invoices a credit note credits, sorted. */
  creditedNumbers: string[];
  lines: SalePdfLine[];
  /** One row per VAT label; the layout shows them when there are several. */
  vatRates: { label: string; base: string; amount: string }[];
  totals: {
    subtotal: string;
    tax: string;
    total: string;
    withholding: string;
    otherTaxes: string;
    payable: string;
  };
}

/** A stored amount with at least two decimals: "100.000000" prints "100.00", "24.0000" prints "24.00". */
function plain(x: string): string {
  const m = new Money(x);
  return m.toFixed(Math.max(2, m.decimalPlaces()));
}

type VatTax = {
  rate: string | null;
  exemptionReasonCode: string | null;
  exemptionReasonText: string | null;
};

function taxLabel(rate: string | null): string {
  return rate === null ? "Not subject" : `${plain(rate)}%`;
}

function taxNote(vat: VatTax | undefined): string | null {
  if (!vat) return null;
  return (
    [
      vatExemptionByCode(vat.exemptionReasonCode)?.printed ??
        vat.exemptionReasonCode,
      vat.exemptionReasonText,
    ]
      .filter(Boolean)
      .join(", ") || null
  );
}

/** One row per rate: the categories without VAT share theirs. */
function vatRows(
  taxes: { rate: string | null; baseAmount: string; amount: string }[],
): { label: string; base: string; amount: string }[] {
  const rows = new Map<
    string,
    { label: string; base: string; amount: string }
  >();
  for (const t of taxes) {
    const label =
      t.rate === null ? "Not subject to VAT" : `VAT ${taxLabel(t.rate)}`;
    const row = rows.get(label);
    if (row) {
      row.base = sumAmounts([row.base, t.baseAmount]);
      row.amount = sumAmounts([row.amount, t.amount]);
    } else {
      rows.set(label, { label, base: t.baseAmount, amount: t.amount });
    }
  }
  return [...rows.values()];
}

function addressOf(
  details: Record<string, string> | null,
  country: string | null,
): string | null {
  const d = details ?? {};
  const parts = [
    d.addressLine1,
    d.addressLine2,
    [d.city, d.postalCode].filter(Boolean).join(" "),
    d.region,
    country,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * The data of the PDF of an invoice or credit note, read from `document`.
 * Null for a document that is missing, belongs to another organisation, is
 * deleted or was issued elsewhere and not imported from a file. An issued
 * document prints the counterparty it froze at issue; a draft follows the
 * contact.
 */
export async function salePdfData(
  db: Db,
  orgId: string,
  id: string,
  kind: Extract<Kind, "invoice" | "credit_note">,
): Promise<SalePdfData | null> {
  const stored = await storedDocument(db, orgId, id, kind);
  if (!stored) return null;
  const { doc: v } = stored;
  if (v.deletedAt || (v.issuer === "external" && v.origin !== "import"))
    return null;

  const draft = v.status === "draft";
  const own = draft
    ? { name: stored.contactName, ...stored.preview }
    : {
        name: v.counterpartyName,
        counterpartyTaxId: v.counterpartyTaxId,
        counterpartyCountry: v.counterpartyCountry,
        counterpartyDetails: v.counterpartyDetails as Record<
          string,
          string
        > | null,
      };
  const creditedNumbers = (await linksOf(db, orgId, id))
    .filter((l) => l.type === "credits" && l.direction === "from")
    .flatMap((l) => (l.number ? [l.number] : []))
    .sort();
  const taxBreakdown = await taxBreakdownOf(db, orgId, id);

  return {
    id: v.id,
    state: draft ? "draft" : v.status === "void" ? "void" : "issued",
    number: v.number,
    issueDate: v.issueDate,
    dueDate: v.dueDate,
    currencyCode: v.currencyCode,
    exchangeRate: new Money(v.exchangeRate).eq(1)
      ? null
      : plain(v.exchangeRate),
    pricesIncludeTax: v.pricesIncludeTax,
    party: {
      name: own.name ?? "",
      email: draft ? stored.contactEmail : null,
      taxId: own.counterpartyTaxId ?? null,
      address: addressOf(
        own.counterpartyDetails ?? null,
        own.counterpartyCountry ?? null,
      ),
    },
    reason: v.reason,
    reasonNote: v.reasonNote,
    notes: v.notes,
    terms: v.terms,
    voidReason: v.voidReason,
    creditedNumbers,
    lines: stored.lines.map((l) => {
      const vat = l.taxes.find((t) => t.taxType === "vat");
      return {
        name: l.name,
        description: l.description,
        quantity: l.quantity,
        unit: unitWord(l.unitCode),
        unitPrice: plain(l.unitPrice),
        tax: vat ? taxLabel(vat.rate) : "",
        taxNote: taxNote(vat),
        // A price with tax in it shows the line with its tax, like the unit price.
        total:
          v.pricesIncludeTax && vat
            ? sumAmounts([l.netAmount, vat.amount])
            : l.netAmount,
      };
    }),
    vatRates: vatRows(taxBreakdown.filter((t) => t.taxType === "vat")),
    totals: {
      subtotal: v.taxExclusiveTotal,
      tax: v.vatTotal,
      total: v.taxInclusiveTotal,
      withholding: v.withholdingTotal,
      otherTaxes: v.otherTaxTotal,
      payable: v.payableTotal,
    },
  };
}
