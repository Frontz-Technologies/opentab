import { type CapabilityOutput } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

/** A bill or a supplier credit, as `get` answers. */
export type BillDetail = CapabilityOutput<"get_bill">;

/** An id that is not one's own, unknown, malformed or not allowed. */
const NOT_THERE = ["not_found", "invalid_input", "forbidden"];

async function get(
  name: "get_bill" | "get_supplier_credit",
  id: string,
): Promise<BillDetail | null> {
  const result = await runAction(name, { id });
  if (result.ok) return result.data.deletedAt ? null : result.data;
  if (NOT_THERE.includes(result.error.code)) return null;
  throw new Error(`${name}: ${result.error.code}`);
}

/** The expense of this id, of either kind, or null: the same 404 for all reasons. */
export async function loadBill(id: string): Promise<BillDetail | null> {
  return (await get("get_bill", id)) ?? get("get_supplier_credit", id);
}
