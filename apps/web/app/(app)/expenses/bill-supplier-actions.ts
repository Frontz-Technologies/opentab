"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { contextForWeb, execute } from "@/lib/capabilities";
import { authorizeSession } from "@/lib/permissions";
import { loadBill } from "./[id]/bill-load";

type Result = { ok: true } | { ok: false; key: string; code?: string };

const failed = (key: string): Result => ({
  ok: false,
  key,
  ...(key === "noPermission" && { code: "forbidden" }),
});

/**
 * Keeps the named supplier of an expense as a contact and puts the expense on
 * it. The name and the tax ID are the stored ones, never the caller's.
 */
export async function saveSupplierContact(raw: unknown): Promise<Result> {
  if (!(await authorizeSession("books.write"))) return failed("noPermission");
  const parsed = z.strictObject({ documentId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return failed("generic");
  const bill = await loadBill(parsed.data.documentId);
  if (!bill || bill.contactId || !bill.counterpartyName) {
    return failed("generic");
  }
  const ctx = await contextForWeb();
  const made = await execute(
    "create_contact",
    {
      type: "supplier",
      classification: "business",
      company: bill.counterpartyName,
      ...(bill.counterpartyTaxId && { vatNumber: bill.counterpartyTaxId }),
    },
    ctx,
  );
  if (!made.ok) {
    return failed(made.error.code === "invalid_input" ? "taxId" : "generic");
  }
  const saved = await execute(
    `update_${bill.kind as "bill" | "supplier_credit"}`,
    { id: bill.id, contactId: made.data.id },
    ctx,
  );
  if (!saved.ok) return failed("generic");
  revalidatePath("/expenses");
  revalidatePath(`/expenses/${bill.id}`);
  revalidatePath("/contacts");
  return { ok: true };
}
