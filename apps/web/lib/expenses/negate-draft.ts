import type { PreparedDraftExpense } from "./draft-expenses";

const negate = (amount: string): string => {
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
        unitPrice: negate(item.unitPrice),
        ...(item.taxAmount === undefined
          ? {}
          : { taxAmount: negate(item.taxAmount) }),
      })),
    },
    totals: {
      subtotal: negate(totals.subtotal),
      taxAmount: negate(totals.taxAmount),
      total: negate(totals.total),
    },
  };
}
