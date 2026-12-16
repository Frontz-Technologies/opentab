"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSession } from "@/lib/session";
import { retryPdfFetch } from "@/lib/document-fetch";

const retrySchema = z.object({ documentId: z.string().uuid() });

/** Puts a failed PDF fetch back in the queue. Owner or admin of the caller's organisation only. */
export async function retryPdfFetchAction(
  input: unknown,
): Promise<{ success: boolean }> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  if (session.role !== "owner" && session.role !== "admin") {
    return { success: false };
  }
  const parsed = retrySchema.safeParse(input);
  if (!parsed.success) return { success: false };

  const ok = await retryPdfFetch(session.org.id, parsed.data.documentId);
  if (ok) revalidatePath("/expenses");
  return { success: ok };
}
