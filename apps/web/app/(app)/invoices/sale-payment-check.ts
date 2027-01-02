export type AmountProblem = "invalid" | "zero" | "exceedsOpen";

const cents = (v: string) => {
  const [whole, part = ""] = v.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
};

/** Why a typed payment amount is refused, or null: digits, point, at most 2 decimals, above 0, not above open. */
export function checkAmount(text: string, open: string): AmountProblem | null {
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return "invalid";
  if (cents(text) === 0) return "zero";
  return cents(text) > cents(open) ? "exceedsOpen" : null;
}
