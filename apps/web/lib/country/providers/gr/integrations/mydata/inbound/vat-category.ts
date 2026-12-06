// AADE VAT categories (spec "VAT category" table, section 8.2, same in
// v1.0.9 and v2.0.2). Categories 4 and 10 are both 4%, 5 is 9%, so a rate
// does not identify a category: only the category-to-rate direction is used
// when reading documents.

const RATE_BY_CATEGORY: Readonly<Record<number, string>> = {
  1: "24.00",
  2: "13.00",
  3: "6.00",
  4: "17.00",
  5: "9.00",
  6: "4.00",
  7: "0.00", // without VAT (an exemption category applies)
  9: "3.00", // article 31, law 5057/2023
  10: "4.00", // article 31, law 5057/2023
};

/** Category 8: records without VAT (payroll, amortisations); not a sale or purchase. */
export const VAT_CATEGORY_NO_VAT_RECORD = 8;

/**
 * Rate for a category, or null for category 8 and for codes this version does
 * not know. Callers treat null as 0 percent and keep the code in the text.
 */
export function vatRateForCategory(code: number | string): string | null {
  const n = typeof code === "number" ? code : Number(code);
  if (!Number.isInteger(n)) return null;
  return RATE_BY_CATEGORY[n] ?? null;
}
