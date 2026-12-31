"use server";

import { runAction } from "@/lib/capabilities";

export async function retryPdfFetchAction(input: unknown) {
  return runAction("retry_document_pdf", input);
}
