"use server";

import { runAction } from "@/lib/capabilities";

export async function resolveInboxFlag(input: unknown) {
  return runAction("resolve_inbox_flag", input);
}

export async function confirmNoVat(input: unknown) {
  return runAction("confirm_no_vat", input);
}

export async function createBillFromRecord(input: unknown) {
  return runAction("create_bill_from_record", input);
}

export async function ignoreInboxItem(input: unknown) {
  return runAction("ignore_inbox_item", input);
}
