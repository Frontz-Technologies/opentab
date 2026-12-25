import { runAction, type CapabilityOutput } from "@/lib/capabilities";
import { saleSearchInput } from "./sale-params";

export type SaleDetail = CapabilityOutput<"get_invoice">;
/** One page of the list; typed here because the name `search_invoices` is built from a template. */
export type SalePage = {
  items: (Pick<
    SaleDetail,
    | "id"
    | "status"
    | "issuer"
    | "number"
    | "counterpartyName"
    | "contactName"
    | "issueDate"
    | "dueDate"
    | "currencyCode"
    | "exchangeRate"
    | "totals"
    | "openBalance"
    | "paymentState"
    | "sentAt"
  > & { copyStatus: string | null })[];
  total: number;
  nextCursor: string | null;
};

/** One page of the list the URL asks for; a failure is a bug, not an empty list. */
export async function loadSaleList(
  params: Record<string, string | string[] | undefined>,
  today: string,
): Promise<SalePage> {
  const result = await runAction(
    "search_invoices",
    saleSearchInput(params, today),
  );
  if (!result.ok) throw new Error(`search_invoices: ${result.error.code}`);
  return result.data as unknown as SalePage;
}

/** The invoice, or null for an id that is another organisation's, deleted, unknown or malformed. */
export async function loadSale(id: string): Promise<SaleDetail | null> {
  const result = await runAction("get_invoice", { id });
  return result.ok ? result.data : null;
}
