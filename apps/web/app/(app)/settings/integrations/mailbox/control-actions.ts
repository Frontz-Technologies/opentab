"use server";

import { runAction } from "@/lib/capabilities";

/** "Read now": asks for a run. At most one a minute. */
export async function readMailboxNow() {
  return runAction("read_mailbox_now", {});
}

/** "Re-read the folder": starts the first-read window again. */
export async function rereadMailboxFolder() {
  return runAction("reread_mailbox_folder", {});
}

/** Pause or resume. The saved password and destination stay as they are. */
export async function setMailboxEnabled(enabled: unknown) {
  return runAction("set_mailbox_enabled", { enabled });
}
