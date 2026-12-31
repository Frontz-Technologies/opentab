import type { ExecutionContext } from "../core/context";
import { scopeFor } from "../core/scope";
import { outcomeOf, readRow, viewOf } from "./store";

/**
 * What each of these proposals of this user is now, for the model to read. An
 * id with no row of this user's has no entry.
 */
export function proposalOutcomes(ctx: ExecutionContext, ids: string[]) {
  return scopeFor(ctx).inOrg(async (db) => {
    const found = new Map<string, ReturnType<typeof outcomeOf>>();
    for (const id of new Set(ids)) {
      const row = await readRow(db, ctx, id);
      if (row) found.set(id, outcomeOf(viewOf(row)));
    }
    return found;
  });
}
