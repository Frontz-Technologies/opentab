import type { Db } from "@opentab/db";
import { checkMailboxHost, saveMailboxAccount } from "@/lib/mailbox";

type SaveInput = Parameters<typeof saveMailboxAccount>[1];

/** `saveMailboxAccount` with the connection and the host check a capability passes. */
export async function saveMailbox(
  db: Db,
  orgId: string,
  input: SaveInput | Record<string, unknown>,
) {
  const host = (input as { host?: unknown }).host;
  const hostCheck =
    typeof host === "string" ? await checkMailboxHost(host, orgId) : "public";
  return saveMailboxAccount(orgId, input as SaveInput, db, hostCheck);
}
