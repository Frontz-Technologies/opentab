import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import { PURCHASE_KINDS } from "@/lib/books";

/** The side of the list a `document` row lands on: sales (`invoice`) or purchases (`expense`). */
export type ListSide = "expense" | "invoice";

/** Sale kinds the documents list shows. Credit and debit notes have their own list. */
const LISTED_KINDS = {
  invoice: ["invoice"],
  expense: [...PURCHASE_KINDS],
};

/**
 * One side of the list over `document`. Soft-deleted rows never show; a void
 * bill is a deleted expense, while a void invoice stays like a cancelled one.
 */
export function documentConditions(orgId: string, side: ListSide): SQL {
  return and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, LISTED_KINDS[side]),
    side === "expense" ? ne(documents.status, "void") : undefined,
  ) as SQL;
}
