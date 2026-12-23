import "server-only";
import { cache } from "react";
import { execute, type ExecutionContext } from "@/lib/capabilities";

type Which = "current" | "previous";

/** One holder per organisation and period for the length of a request. */
const holderFor = cache(
  (_orgId: string, _which: Which): { run?: Promise<unknown> } => ({}),
);

/**
 * Memoizes get_vat_position per request; the dashboard calls it twice, so the
 * second caller reuses the first promise, failures included.
 */
export function getVatPositionOnce(
  ctx: ExecutionContext,
  which: Which,
): Promise<unknown> {
  const holder = holderFor(ctx.principal.orgId, which);
  holder.run ??= (async () => {
    const result = await execute("get_vat_position", { which }, ctx);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  })();
  return holder.run;
}
