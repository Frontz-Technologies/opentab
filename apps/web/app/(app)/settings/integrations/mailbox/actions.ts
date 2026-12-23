"use server";

import { runAction } from "@/lib/capabilities";

/** The password is in the input and in no result, error or redirect. */
export async function saveMailbox(input: unknown) {
  return runAction("save_mailbox", input);
}

/** Connects with the typed values and lists the folders with their counts. */
export async function testMailbox(input: unknown) {
  return runAction("test_mailbox_connection", input);
}

/** Deletes the saved password and stops reading. */
export async function disconnectMailbox() {
  return runAction("delete_mailbox", {});
}
