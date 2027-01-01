import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Kind } from "@/lib/books";
import type { HandlerContext } from "../../core/context";

/** What a document is, for an audit row that names it. */
export async function kindOf(ctx: HandlerContext, id: string) {
  const [row] = await ctx.db
    .select({ kind: documents.kind })
    .from(documents)
    .where(and(eq(documents.orgId, ctx.principal.orgId), eq(documents.id, id)));
  return row!.kind as Kind;
}
