"use server";

import { runAction } from "@/lib/capabilities";

export async function syncNow() {
  return runAction("sync_mydata_now", {});
}

export async function rescan() {
  return runAction("rescan_mydata", {});
}

export async function saveStartDate(date: string) {
  return runAction("set_mydata_start_date", { date });
}

export async function previewMarkImportedPaid(date: string) {
  return runAction("preview_mydata_mark_paid", { date });
}

export async function confirmMarkImportedPaid(input: unknown) {
  return runAction("mark_mydata_imported_paid", input);
}

export async function getBatchInvoices(input: unknown) {
  return runAction("get_mydata_batch_invoices", input);
}

export async function getRecentBulkBatches() {
  return runAction("search_mydata_bulk_batches", {});
}
