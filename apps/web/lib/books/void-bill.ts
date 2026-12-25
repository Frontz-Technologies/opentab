import type { Db } from "@opentab/db";
import { applyTransition } from "./actions";
import { lockBillWithPayments, wholePayment } from "./paid-on";
import { voidPayment } from "./payments";
import { assertVersion } from "./version";

/**
 * Voids a bill. `withPayment`: the one whole payment is voided first (several
 * or partial payments: `several_payments`); without it a paid bill is refused
 * as the action map says, naming void_payment. Payment first, then the bill, as
 * voidPayment locks; one transaction, so a refusal leaves both as they were.
 */
export async function voidBill(
  db: Db,
  input: {
    orgId: string;
    documentId: string;
    reason?: string;
    withPayment: boolean;
    version?: string;
  },
): Promise<{ status: string; number: string | null }> {
  const { orgId, documentId } = input;
  return db.transaction(async (tx) => {
    const { doc, held } = await lockBillWithPayments(tx, orgId, documentId);
    // Before the payment moves the bill's own version.
    assertVersion(doc, input.version);
    if (input.withPayment) {
      const whole = await wholePayment(tx, doc, held);
      if (whole) await voidPayment(tx, { orgId, paymentId: whole.id });
    }
    return applyTransition(tx, {
      orgId,
      documentId,
      action: "void",
      voidReason: input.reason,
    });
  });
}
