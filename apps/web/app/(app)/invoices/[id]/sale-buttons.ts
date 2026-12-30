import { copyOf } from "../sale-copy";
import { creditBlock } from "../sale-credit";
import type { SaleDetail } from "../sale-load";

const WAITING = ["pending", "submitted", "retry_scheduled", "cancelling"];
// A copy that is there, or that a person said is there, is not sent again.
const SETTLED = ["confirmed", "stated", "unclear"];

/** A send may start: none is waiting or unclear, and the invoice was not sent or its last send failed. */
function sendable(sale: SaleDetail) {
  const { word } = copyOf(sale);
  if (WAITING.includes(word ?? "") || SETTLED.includes(word ?? ""))
    return false;
  return !sale.sentAt || word !== null;
}

/** Which buttons an invoice offers. The server decides again; this only hides what would be refused. */
export function saleButtons(sale: SaleDetail, canWrite: boolean) {
  const allowed = new Set(sale.allowedActions);
  const can = (action: string) => canWrite && allowed.has(action);
  const own = canWrite && sale.issuer !== "external";
  const voidable =
    canWrite && (sale.issuer !== "external" || sale.origin === "import");
  const issued = sale.status === "issued";
  const paid = sale.payments.some((p) => !p.voidedAt);
  return {
    issue: can("issue"),
    delete: can("delete"),
    send: own && can("send") && issued && sendable(sale),
    pay: can("record_payment"),
    cancel: voidable && can("void"),
    cancelPaymentFirst: voidable && issued && paid && !allowed.has("void"),
    cancelCreditFirst:
      voidable &&
      sale.kind === "invoice" &&
      issued &&
      !paid &&
      !allowed.has("void"),
    credit: canWrite && sale.kind === "invoice" && creditBlock(sale) === null,
  };
}
