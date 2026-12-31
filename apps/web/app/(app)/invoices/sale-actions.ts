"use server";

import { runAction } from "@/lib/capabilities";

export async function issueInvoice(input: unknown) {
  return runAction("issue_invoice", input);
}
export async function sendInvoice(input: unknown) {
  return runAction("send_invoice", input);
}
export async function voidInvoice(input: unknown) {
  return runAction("void_invoice", input);
}
export async function deleteInvoice(input: unknown) {
  return runAction("delete_invoice", input);
}
export async function restoreInvoice(input: unknown) {
  return runAction("restore_invoice", input);
}

export async function issueCreditNote(input: unknown) {
  return runAction("issue_credit_note", input);
}
export async function sendCreditNote(input: unknown) {
  return runAction("send_credit_note", input);
}
export async function voidCreditNote(input: unknown) {
  return runAction("void_credit_note", input);
}
export async function deleteCreditNote(input: unknown) {
  return runAction("delete_credit_note", input);
}
export async function restoreCreditNote(input: unknown) {
  return runAction("restore_credit_note", input);
}

export async function sendQuote(input: unknown) {
  return runAction("send_quote", input);
}
export async function acceptQuote(input: unknown) {
  return runAction("accept_quote", input);
}
export async function rejectQuote(input: unknown) {
  return runAction("reject_quote", input);
}
export async function deleteQuote(input: unknown) {
  return runAction("delete_quote", input);
}
export async function restoreQuote(input: unknown) {
  return runAction("restore_quote", input);
}
export async function convertQuote(input: unknown) {
  return runAction("convert_quote", input);
}

/** The dialog sends the same key for the same attempt: one payment per key. */
export async function recordInvoicePayment(
  input: unknown,
  idempotencyKey: string,
) {
  return runAction("record_payment_invoice", input, { idempotencyKey });
}
export async function voidPayment(input: unknown) {
  return runAction("void_payment", input);
}

export async function resolveSendInvoice(input: unknown) {
  return runAction("resolve_send_invoice", input);
}
export async function resolveSendCreditNote(input: unknown) {
  return runAction("resolve_send_credit_note", input);
}
export async function cancelCopyInvoice(input: unknown) {
  return runAction("cancel_copy_invoice", input);
}

export async function getSaleRate(input: unknown) {
  return runAction("get_sale_rate", input);
}
