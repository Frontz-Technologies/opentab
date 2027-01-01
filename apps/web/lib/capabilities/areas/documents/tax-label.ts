import type { viewOf } from "./view";

type Tax = Awaited<ReturnType<typeof viewOf>>["lines"][number]["taxes"][number];

/** What a category means; S needs no word beside its rate. */
const CATEGORY_WORDS: Record<string, string> = {
  Z: "zero rated",
  E: "exempt category",
  AE: "reverse charge",
  K: "intra-EU supply",
  G: "export",
  O: "outside VAT scope",
  L: "IGIC",
  M: "IPSI",
};
/** A line's tax as the approval card reads it. */
export const taxLabel = (t: Tax) =>
  [
    `${t.taxType === "vat" ? "VAT" : t.taxType}${t.rate ? ` ${Number(t.rate)}%` : ""}`,
    t.categoryCode &&
      t.categoryCode !== "S" &&
      `(${CATEGORY_WORDS[t.categoryCode] ?? t.categoryCode})`,
    (t.exemptionReasonCode || t.exemptionReasonText) &&
      `exempt ${t.exemptionReasonCode ?? ""}: ${t.exemptionReasonText ?? ""}`,
    `base ${t.baseAmount} tax ${t.amount}`,
  ]
    .filter(Boolean)
    .join(" ");
