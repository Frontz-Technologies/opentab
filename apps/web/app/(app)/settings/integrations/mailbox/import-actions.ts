"use server";

import { revalidatePath } from "next/cache";
import { importNotInvoice } from "@/lib/documents";
import { sourceRecordIdSchema } from "@/lib/entities";
import { authorize } from "@/lib/permissions";

/** What the button gets back: a word the page translates, never raw text. */
export type ImportResult =
  { ok: true } | { ok: false; code: "forbidden" | "invalid" | "not_found" };

/** "Import anyway": a file judged not to be an invoice becomes a to-do. */
export async function importNotInvoiceFile(
  input: unknown,
): Promise<ImportResult> {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, code: "forbidden" };
  const parsed = sourceRecordIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };

  const done = await importNotInvoice(
    principal.orgId,
    parsed.data.inboundDocumentId,
  );
  revalidatePath("/settings/integrations/mailbox");
  revalidatePath("/settings/integrations");
  revalidatePath("/inbox");
  return done ? { ok: true } : { ok: false, code: "not_found" };
}
