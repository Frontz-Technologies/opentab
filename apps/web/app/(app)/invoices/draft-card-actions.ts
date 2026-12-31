"use server";

import { runAction } from "@/lib/capabilities";

/** What the chat card of a draft invoice shows before the user approves it. */
export async function previewDraftForCard(input: unknown) {
  return runAction("preview_draft_invoice", input);
}
