import type { Db } from "@opentab/db";
import type { InboundDocument } from "@opentab/db/schema";
import {
  claimAndFill,
  inOneTransaction,
  type LinkAndFillResult,
} from "@/lib/documents/claim";

/** `claimAndFill` in its own transaction: rolled back unless the result is "linked". */
export async function claimAndFillInOwnTx(
  db: Db,
  orgId: string,
  row: InboundDocument,
  expenseId: string,
  method: string,
  options: Parameters<typeof claimAndFill>[5] = {},
): Promise<LinkAndFillResult> {
  let result: LinkAndFillResult = "lost";
  await inOneTransaction(db, async (tx) => {
    result = await claimAndFill(tx, orgId, row, expenseId, method, options);
    return result === "linked" ? true : null;
  });
  return result;
}
