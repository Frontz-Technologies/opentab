import { type CapabilityOutput } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";
import { saleSearchInput } from "./sale-params";
import type { SaleKind } from "./sale-screen";

export type SaleDetail = CapabilityOutput<"get_invoice">;
/** One page of the list, typed by the capability's own schema. */
export type SalePage = CapabilityOutput<"search_invoices">;

/** One page of the list the URL asks for through `search_invoices` or `search_credit_notes`; a failure is a bug, not an empty list. */
export async function loadSaleList(
  params: Record<string, string | string[] | undefined>,
  today: string,
  kind: SaleKind = "invoice",
): Promise<SalePage> {
  const result = await runAction(
    `search_${kind}s`,
    saleSearchInput(params, today, kind),
  );
  if (!result.ok) throw new Error(`search_${kind}s: ${result.error.code}`);
  return result.data;
}

/** The invoice or credit note, or null for an id that is another organisation's, deleted, unknown or malformed. */
export async function loadSale(
  id: string,
  kind: SaleKind = "invoice",
): Promise<SaleDetail | null> {
  const result = await runAction(`get_${kind}`, { id });
  if (result.ok) return result.data.deletedAt ? null : result.data;
  // Not yours, unknown, malformed or not allowed: the same 404. Anything else is a bug.
  if (["not_found", "invalid_input", "forbidden"].includes(result.error.code))
    return null;
  throw new Error(`get_${kind}: ${result.error.code}`);
}
