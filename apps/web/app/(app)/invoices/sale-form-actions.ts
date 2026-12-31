"use server";

import { runAction, type CapabilityResult } from "@/lib/capabilities";

/** What a save gives the form: a repeat of the same form is `replayed`. */
export type SavedSale = CapabilityResult<{
  id: string;
  status: string;
  replayed: boolean;
}>;

export async function createInvoice(input: unknown): Promise<SavedSale> {
  return runAction("create_invoice", input);
}
export async function createIssuedInvoice(input: unknown): Promise<SavedSale> {
  return runAction("create_issued_invoice", input);
}
export async function createCreditNote(input: unknown): Promise<SavedSale> {
  return runAction("create_credit_note", input);
}
export async function createIssuedCreditNote(
  input: unknown,
): Promise<SavedSale> {
  return runAction("create_issued_credit_note", input);
}
/** A quote never is issued, so there is no publish twin. */
export async function createQuote(input: unknown): Promise<SavedSale> {
  return runAction("create_quote", input);
}
