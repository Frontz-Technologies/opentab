"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { invoiceSequences, updateInvoiceNumberingSchema } from "@/lib/entities";
import { createLogger } from "@/lib/logging";

const log = createLogger("invoice-numbering");

export async function updateInvoiceNumbering(formData: FormData) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  // Owner|admin only: numbering sets the org-wide prefix/pattern for every
  // future invoice number, so members and accountants must not call it.
  if (session.role !== "owner" && session.role !== "admin") {
    throw new Error("Forbidden");
  }

  const orgId = session.org.id;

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
