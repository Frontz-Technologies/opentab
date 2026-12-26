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
  if (result.ok) return result.data.deletedAt ? null : result.data;
  // Not yours, unknown, malformed or not allowed: the same 404. Anything else is a bug.
  if (["not_found", "invalid_input", "forbidden"].includes(result.error.code))
    return null;
  throw new Error(`get_invoice: ${result.error.code}`);
}
