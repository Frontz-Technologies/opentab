"use server";

import { revalidatePath } from "next/cache";
import { confirmNoVat } from "@/lib/documents";
import { markNoVatSchema } from "@/lib/entities";
import { getSession } from "@/lib/session";

type NoVatResult =
  | { success: true }
  | {
      success: false;
      error: "invalid" | "forbidden" | "not_found" | "unsupported";
    };

/**
 * Records that a zero-VAT expense is correct, so it leaves the "Missing VAT"
 * filter. The org comes from the session. Accountants can read, not change.
 */
export async function markNoVat(expenseId: string): Promise<NoVatResult> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const parsed = markNoVatSchema.safeParse({ expenseId });
  if (!parsed.success) return { success: false, error: "invalid" };
  if (session.role === "accountant") {
    return { success: false, error: "forbidden" };
  }

  const result = await confirmNoVat(session.org.id, parsed.data.expenseId);
  revalidatePath("/expenses");
  revalidatePath("/documents");
  return result.kind === "confirmed"
    ? { success: true }
    : { success: false, error: result.kind };
}
