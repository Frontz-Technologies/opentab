import type { PreparedDraftExpense } from "./draft-expenses";

/** An amount with its sign flipped; zero stays "0.00". */
export const negateAmount = (amount: string): string => {
  const cents = Math.round(Number(amount) * 100);
  return cents === 0 ? "0.00" : (-cents / 100).toFixed(2);
};

/**
 * A copy of a prepared draft with its amounts turned into a credit: unit
 * prices, line VAT and totals negated. The draft is prepared with positive
 * amounts because the input schemas refuse a minus sign; this runs just
 * before the insert.
 */
export function negatePreparedExpense(
  prepared: PreparedDraftExpense,
): PreparedDraftExpense {
  const { totals } = prepared;
  return {
    ...prepared,
    data: {
      ...prepared.data,
      items: prepared.data.items.map((item) => ({
        ...item,
        unitPrice: negateAmount(item.unitPrice),
        ...(item.taxAmount === undefined
          ? {}
          : { taxAmount: negateAmount(item.taxAmount) }),
      })),
    },
    totals: {
      subtotal: negateAmount(totals.subtotal),
      taxAmount: negateAmount(totals.taxAmount),
      total: negateAmount(totals.total),
    },
  };
}
