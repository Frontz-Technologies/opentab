import { bookedVatAgrees } from "./booked-vat";
import { signedAmount } from "./signed-amount";
import type { FlagDetail } from "./types";

/** The flag detail with the expense's current total and VAT, so the card shows today's amounts, not those at flag time. */
export function withCurrentExpense(
  detail: FlagDetail | null,
  current: { total: string; taxAmount: string } | undefined,
) {
  if (!detail || current === undefined) return detail;
  if (detail.documentVat === null) {
    return { ...detail, canonicalAmount: current.total };
  }
  return {
    ...detail,
    canonicalAmount: current.total,
    canonicalVat: current.taxAmount,
    vatDiffers: !bookedVatAgrees(
      { bookedVat: detail.documentVat },
      { taxAmount: current.taxAmount },
    ),
  };
}

/**
 * A source record's amounts carry its kind's sign (a credit note shows a
 * minus); the expense side is stored signed already.
 */
export function withSourceSign(
  detail: FlagDetail | null,
  recordKind: string | null | undefined,
) {
  if (!detail) return detail;
  return {
    ...detail,
    documentAmount: signedAmount(recordKind ?? null, detail.documentAmount),
    documentVat: signedAmount(recordKind ?? null, detail.documentVat),
  };
}
