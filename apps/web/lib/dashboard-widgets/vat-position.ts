import "server-only";
import { cache } from "react";
import {
  executeTool,
  getCatalogueTool,
  type ToolContext,
} from "@/lib/tool-catalogue";

type Which = "current" | "previous";

/** One holder per organisation and period for the length of a request. */
const holderFor = cache(
  (_orgId: string, _which: Which): { run?: Promise<unknown> } => ({}),
);

/**
 * The `get_vat_position` answer, computed once per request. The dashboard
 * asks for the current period twice (the VAT widget and the VAT insight), so
 * the second caller reuses the first call's promise, failures included.
 */
export function getVatPositionOnce(
  ctx: ToolContext,
  which: Which,
): Promise<unknown> {
  const holder = holderFor(ctx.orgId, which);
  holder.run ??= (async () => {
    const tool = getCatalogueTool("get_vat_position");
    if (!tool) throw new Error("unknown tool get_vat_position");
    return executeTool(tool, ctx, { which });
  })();
  return holder.run;
}
