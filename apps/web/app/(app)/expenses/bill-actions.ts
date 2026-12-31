"use server";

import { runAction } from "@/lib/capabilities";

export async function createBill(input: unknown) {
  return runAction("create_bill", input);
}
export async function createSupplierCredit(input: unknown) {
  return runAction("create_supplier_credit", input);
}
export async function updateBill(input: unknown) {
  return runAction("update_bill", input);
}
export async function updateSupplierCredit(input: unknown) {
  return runAction("update_supplier_credit", input);
}
export async function createBillFromInbox(input: unknown) {
  return runAction("create_bill_from_inbox", input);
}
export async function linkInboxFile(input: unknown) {
  return runAction("link_inbox_file", input);
}
export async function nameRecordSupplier(input: unknown) {
  return runAction("name_record_supplier", input);
}
export async function checkBillMatch(input: unknown) {
  return runAction("check_bill_match", input);
}
export async function addDocumentFile(input: unknown) {
  return runAction("add_document_file", input);
}
export async function removeDocumentFile(input: unknown) {
  return runAction("remove_document_file", input);
}
export async function voidBill(input: unknown) {
  return runAction("void_bill", input);
}
export async function voidSupplierCredit(input: unknown) {
  return runAction("void_supplier_credit", input);
}

/** The dialog sends the same key for the same attempt: one payment per key. */
export async function recordBillPayment(
  input: unknown,
  idempotencyKey: string,
) {
  return runAction("record_payment_bill", input, { idempotencyKey });
}
