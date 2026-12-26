import { runAction, type CapabilityOutput } from "@/lib/capabilities";
import { saleSearchInput } from "./sale-params";

export type SaleDetail = CapabilityOutput<"get_invoice">;
/** One page of the list, typed by the capability's own schema. */
export type SalePage = CapabilityOutput<"search_invoices">;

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
  return result.data;
}

/** The invoice, or null for an id that is another organisation's, deleted, unknown or malformed. */
export async function loadSale(id: string): Promise<SaleDetail | null> {
  const result = await runAction("get_invoice", { id });
  return result.ok ? result.data : null;
}
