import { copyOf } from "../sale-copy";
import type { SaleDetail } from "../sale-load";

const WAITING = ["pending", "submitted", "retry_scheduled", "cancelling"];

/** Which buttons an invoice offers. The server decides again; this only hides what would be refused. */
export function saleButtons(sale: SaleDetail, canWrite: boolean) {
  const allowed = new Set(sale.allowedActions);
  const external = sale.issuer === "external";
  const { word } = copyOf(sale);
  const paid = sale.payments.some((p) => !p.voidedAt);
  const none = !canWrite;
  return {
    issue: !none && allowed.has("issue"),
    delete: !none && allowed.has("delete"),
    send:
      !none &&
      !external &&
      allowed.has("send") &&
      sale.status === "issued" &&
      !WAITING.includes(word ?? "") &&
      (!sale.sentAt ||
        (word !== null &&
          word !== "confirmed" &&
          word !== "unclear" &&
          word !== "stated")),
    pay: !none && allowed.has("record_payment"),
    cancel: !none && !external && allowed.has("void"),
    cancelPaymentFirst:
      !none &&
      !external &&
      sale.status === "issued" &&
      paid &&
      !allowed.has("void"),
    credit:
      !none &&
      !external &&
      sale.status === "issued" &&
      Number(sale.credited) < Number(sale.totals.payableTotal),
  };
}
