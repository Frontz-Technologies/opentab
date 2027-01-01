import type { viewOf } from "./view";

type Tax = Awaited<ReturnType<typeof viewOf>>["lines"][number]["taxes"][number];

/** A line's tax for the approval card, which puts the category code in words. */
export const taxLabel = (t: Tax) =>
  [
    `${t.taxType === "vat" ? "VAT" : t.taxType}${t.rate ? ` ${Number(t.rate)}%` : ""}`,
    t.categoryCode && t.categoryCode !== "S" && `(${t.categoryCode})`,
    (t.exemptionReasonCode || t.exemptionReasonText) &&
      `exempt ${t.exemptionReasonCode ?? ""}: ${t.exemptionReasonText ?? ""}`,
    `base ${t.baseAmount} tax ${t.amount}`,
  ]
    .filter(Boolean)
    .join(" ");
