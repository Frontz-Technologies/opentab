"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { db } from "@/lib/db";
import { invoiceSequences, updateInvoiceNumberingSchema } from "@/lib/entities";
import { createLogger } from "@/lib/logging";

const log = createLogger("invoice-numbering");

export async function updateInvoiceNumbering(formData: FormData) {
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const orgId = principal.orgId;

  const parsed = updateInvoiceNumberingSchema.safeParse({
    prefix: formData.get("prefix"),
    digitCount: formData.get("digitCount"),
    includeYear: formData.get("includeYear") === "true",
    pattern: formData.get("pattern") ?? "",
  });

  if (!parsed.success) {
    log.warn("invoice numbering validation failed", {
      orgId,
      errors: parsed.error.flatten().fieldErrors,
    });
    return { success: false, error: parsed.error.flatten().fieldErrors };
  }

  const data = parsed.data;
  // Upsert on the unique (orgId, type) index; SELECT-then-INSERT races when two
  // first-time saves on a fresh org both take the INSERT branch.
  await db
    .insert(invoiceSequences)
    .values({
      orgId,
      type: "invoice",
      prefix: data.prefix,
      digitCount: data.digitCount,
      includeYear: data.includeYear,
      pattern: data.pattern,
      // nextNumber defaults to 1 in the schema.
    })
    .onConflictDoUpdate({
      target: [invoiceSequences.orgId, invoiceSequences.type],
      set: {
        prefix: data.prefix,
        digitCount: data.digitCount,
        includeYear: data.includeYear,
        pattern: data.pattern,
      },
    });

  log.info("invoice numbering updated", {
    orgId,
    prefix: data.prefix,
    pattern: data.pattern,
  });

  revalidatePath("/settings/numbering");
  return { success: true };
}
