import type { InboxItemLinkMethod } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { InboxItem } from "@opentab/db/schema";
import {
  claimAndFill,
  inOneTransaction,
  type LinkAndFillResult,
} from "@/lib/inbox/claim";

/** `claimAndFill` in its own transaction: rolled back unless the result is "linked". */
export async function claimAndFillInOwnTx(
  db: Db,
  orgId: string,
  row: InboxItem,
  expenseId: string,
  method: InboxItemLinkMethod,
  options: Parameters<typeof claimAndFill>[5] = {},
): Promise<LinkAndFillResult> {
  let result: LinkAndFillResult = "lost";
  await inOneTransaction(db, async (tx) => {
    result = await claimAndFill(tx, orgId, row, expenseId, method, options);
    return result === "linked" ? true : null;
  });
  return result;
}
