import type { Db } from "@opentab/db";
import type { InboxItem } from "@opentab/db/schema";
import { writeRow, type WriteRequest } from "@/lib/inbox/apply";
import { withOrgLock } from "@/lib/inbox/lock";

/** `writeRow` as its callers run it: inside the organisation's turn. */
export const writeInTurn = (
  db: Db,
  orgId: string,
  row: InboxItem,
  req: WriteRequest,
) => withOrgLock(orgId, () => writeRow(db, orgId, row, req));

/** The request that links a stored row to the bill `id`. */
export const linkTo = (id: string, key = `link-${id}`): WriteRequest => ({
  choice: { kind: "link", target: { type: "expense", id } },
  method: "vat_number_amount",
  plan: null,
  claim: {},
  key,
});
