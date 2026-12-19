import type { PreparedDraftExpense } from "./draft-expenses";

/** An amount with its sign flipped; zero stays "0.00". */
export const negateAmount = (amount: string): string => {
  const cents = Math.round(Number(amount) * 100);
  return cents === 0 ? "0.00" : (-cents / 100).toFixed(2);
};

/**
 * Returns a copy of a prepared draft with amounts negated into a credit.
 * Schemas refuse a minus sign, so drafts are prepared positive and negated just
 * before insert.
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
