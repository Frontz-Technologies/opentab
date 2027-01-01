/** The VAT categories a product or a line form offers (UNCL5305). */
export const LINE_CATEGORIES = ["S", "Z", "E", "AE", "K", "G", "O"] as const;

/** What a sale line can hold: the offered ones and the lower rates L and M of stored lines. */
export const SALE_CATEGORIES = ["L", "M", ...LINE_CATEGORIES] as const;

/**
 * Reasons for a line without VAT, the same for every EU country. Codes follow
 * VATEX (EU). printed is the English text for the PDF.
 */
export const VAT_EXEMPTIONS = [
  {
    id: "reverseCharge",
    code: "VATEX-EU-AE",
    categoryCode: "AE",
    printed: "Reverse charge",
  },
  {
    id: "intraEuGoods",
    code: "VATEX-EU-IC",
    categoryCode: "K",
    printed: "Intra-Community supply (Article 138, Directive 2006/112/EC)",
  },
  {
    id: "exportGoods",
    code: "VATEX-EU-G",
    categoryCode: "G",
    printed: "Export outside the EU (Article 146, Directive 2006/112/EC)",
  },
  {
    id: "outsideScope",
    code: "VATEX-EU-O",
    categoryCode: "O",
    printed: "Not subject to VAT",
  },
  {
    id: "smallBusiness",
    code: null,
    categoryCode: "E",
    printed: null,
  },
  {
    id: "medical",
    code: "VATEX-EU-132-1C",
    categoryCode: "E",
    printed: "Exempt from VAT (Article 132(1)(c), Directive 2006/112/EC)",
  },
  {
    id: "hospital",
    code: "VATEX-EU-132-1B",
    categoryCode: "E",
    printed: "Exempt from VAT (Article 132(1)(b), Directive 2006/112/EC)",
  },
  {
    id: "education",
    code: "VATEX-EU-132-1I",
    categoryCode: "E",
    printed: "Exempt from VAT (Article 132(1)(i), Directive 2006/112/EC)",
  },
  {
    id: "tuition",
    code: "VATEX-EU-132-1J",
    categoryCode: "E",
    printed: "Exempt from VAT (Article 132(1)(j), Directive 2006/112/EC)",
  },
  {
    id: "financeRent",
    code: "VATEX-EU-135-1",
    categoryCode: "E",
    printed: "Exempt from VAT (Article 135(1), Directive 2006/112/EC)",
  },
] as const;

export type VatExemptionId = (typeof VAT_EXEMPTIONS)[number]["id"];

export function vatExemptionByCode(
  code: string | null | undefined,
): (typeof VAT_EXEMPTIONS)[number] | undefined {
  if (code == null || code === "") return undefined;
  return VAT_EXEMPTIONS.find((exemption) => exemption.code === code);
}

/** The one listed reason of AE, K, G and O; E has several. */
export const soleExemptionOf = (categoryCode: string) =>
  categoryCode === "E"
    ? undefined
    : VAT_EXEMPTIONS.find((e) => e.categoryCode === categoryCode);

/**
 * A rate typed as 0 needs a reason on a standard line or one of a category that carries it.
 */
export function asksExemptionReason(
  categoryCode: string,
  taxRate: string,
): boolean {
  return (
    taxRate.trim() !== "" &&
    Number(taxRate) === 0 &&
    (categoryCode === "S" || NEEDS_REASON.includes(categoryCode))
  );
}

/** The VAT categories that carry a reason (EN 16931: E, O, AE, K, G). */
const NEEDS_REASON = ["E", "O", "AE", "K", "G"];

/** The one rule, for the form and the books: a VAT line of one of them with neither a code nor a text has no reason. */
export function lacksExemptionReason(tax: {
  taxType: string;
  categoryCode?: string | null;
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
}): boolean {
  return (
    tax.taxType === "vat" &&
    NEEDS_REASON.includes(tax.categoryCode ?? "") &&
    !tax.exemptionReasonCode?.trim() &&
    !tax.exemptionReasonText?.trim()
  );
}

export type ExemptionCodeFault =
  "exemption_reason_unknown" | "exemption_reason_not_allowed";

/** A code belongs to a line without VAT and comes from the list above, with its category. */
export function exemptionCodeFault(tax: {
  taxType: string;
  categoryCode?: string | null;
  exemptionReasonCode?: string | null;
}): ExemptionCodeFault | undefined {
  const code = tax.exemptionReasonCode;
  if (!code?.trim()) return undefined;
  if (tax.taxType !== "vat" || !NEEDS_REASON.includes(tax.categoryCode ?? ""))
    return "exemption_reason_not_allowed";
  const known = vatExemptionByCode(code);
  if (!known || known.categoryCode !== tax.categoryCode)
    return "exemption_reason_unknown";
  return undefined;
}
