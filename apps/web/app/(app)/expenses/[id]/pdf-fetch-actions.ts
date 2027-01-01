"use server";

import { runAction } from "@/lib/web-context";

export async function retryPdfFetchAction(input: unknown) {
  return runAction("retry_document_pdf", input);
}
