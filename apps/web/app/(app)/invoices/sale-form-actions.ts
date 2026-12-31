"use server";

import { runAction } from "@/lib/capabilities";

export async function createInvoice(input: unknown) {
  return runAction("create_invoice", input);
}
export async function createIssuedInvoice(input: unknown) {
  return runAction("create_issued_invoice", input);
}
export async function createCreditNote(input: unknown) {
  return runAction("create_credit_note", input);
}
export async function createIssuedCreditNote(input: unknown) {
  return runAction("create_issued_credit_note", input);
}
/** A quote never is issued, so there is no publish twin. */
export async function createQuote(input: unknown) {
  return runAction("create_quote", input);
}
