"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorize } from "@/lib/permissions";
import { retryPdfFetch } from "@/lib/document-fetch";

const retrySchema = z.object({ documentId: z.string().uuid() });

/** Puts a failed PDF fetch back in the queue. Owner or admin of the caller's organisation only. */
export async function retryPdfFetchAction(
  input: unknown,
): Promise<{ success: boolean; error?: "forbidden" }> {
  const principal = await authorize("settings.manage");
  if (!principal) return { success: false, error: "forbidden" };
  const parsed = retrySchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const ok = await retryPdfFetch(principal.orgId, parsed.data.documentId);
  if (ok) revalidatePath("/expenses");
  return { success: ok };
}
