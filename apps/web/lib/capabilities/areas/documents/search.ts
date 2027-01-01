import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  documents,
  expenseCategories,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { searchDocuments, type SearchInput } from "@/lib/books";
import {
  NEED_KINDS,
  searchBillsSchema,
  searchDocumentsSchema,
} from "@/lib/entities";
import { activeCategories } from "@/lib/expenses";
import { countExpenseIssues, documentIssueConditions } from "@/lib/inbox";
import { defineCapability } from "../../core/define";
import { todayFor, type HandlerContext } from "../../core/context";
import { translate } from "./errors";
import type { Kit } from "./factory";
import { nullableText } from "../output";
import { copyWords } from "./send-queue";
import { searchItem, summaryOf } from "./view";

const count = z.number().int();
const output = z.object({
  items: z.array(searchItem),
  total: count,
  nextCursor: z.string().nullable(),
});

export const billSearchOutput = output.extend({
  items: z.array(
    searchItem.extend({
      categoryName: nullableText,
      /** A payment made by the words of a file stands. */
      paidByFile: z.boolean(),
      needs: z.array(z.enum(NEED_KINDS)),
    }),
  ),
  /** The categories that are on, in the pickers' order; only when asked. */
  categories: z.array(z.object({ id: z.uuid(), name: z.string() })).optional(),
  /** Over every expense that is not void, whatever the filter; only when asked. */
  needsCounts: z
    .object({ any: count, receipt: count, category: count, vat: count })
    .optional(),
});

const PAGING =
  "One page (limit up to 50) with the open balance of each and the total of the whole filter; pass nextCursor back as cursor for the next page.";

async function searchPage(
  ctx: HandlerContext,
  input: Omit<SearchInput, "orgId">,
) {
  const { orgId } = ctx.principal;
  try {
    const page = await searchDocuments(ctx.db, {
      ...input,
      today: input.today ?? todayFor(ctx),
      orgId,
    });
    const words = await copyWords(ctx.db, orgId, page.rows);
    return {
      items: page.rows.map((r, i) => ({
        ...summaryOf(r.doc, r.contactName, r.balance, r.allowedActions),
        copyStatus: words[i],
      })),
      total: page.total,
      nextCursor: page.nextCursor,
    };
  } catch (e) {
    throw translate(e, input.kinds[0]);
  }
}

export function searchCap({ kind, noun, reads }: Kit) {
  return defineCapability({
    ...reads,
    name: `search_${kind}s`,
    operation: "search",
    title: `Search ${noun}s`,
    description: `Finds ${noun}s by number or name, status, contact and issue date, newest first. ${PAGING}`,
    input: searchDocumentsSchema,
    output,
    handler: (ctx, input) => searchPage(ctx, { ...input, kinds: [kind] }),
  });
}

/** What the expense list shows of each row besides the document itself. */
async function expenseFacts(db: Db, orgId: string, ids: string[]) {
  const needs = documentIssueConditions(orgId);
  const rows = await db
    .select({
      id: documents.id,
      categoryName: expenseCategories.name,
      receipt: sql<boolean>`${needs.receipt}`,
      category: sql<boolean>`${needs.category}`,
      vat: sql<boolean>`${needs.vat}`,
      paidByFile: sql<boolean>`exists (
        select 1 from ${paymentAllocations}
        join ${payments} on ${payments.orgId} = ${paymentAllocations.orgId}
          and ${payments.id} = ${paymentAllocations.paymentId}
        where ${paymentAllocations.orgId} = ${documents.orgId}
          and ${paymentAllocations.documentId} = ${documents.id}
          and ${payments.origin} = 'file' and ${payments.voidedAt} is null
      )`,
    })
    .from(documents)
    .leftJoin(
      expenseCategories,
      and(
        eq(expenseCategories.orgId, documents.orgId),
        eq(expenseCategories.id, documents.categoryId),
      ),
    )
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)));
  return new Map(
    rows.map(({ id, categoryName, paidByFile, ...has }) => [
      id,
      { categoryName, paidByFile, needs: NEED_KINDS.filter((k) => has[k]) },
    ]),
  );
}

/** The expense list: bills and the supplier credits against them. */
export function searchBillsCap({ reads }: Kit) {
  return defineCapability({
    ...reads,
    name: "search_bills",
    operation: "search",
    title: "Search bills",
    description: `Finds expenses (bills and supplier credits, or one \`kind\`) by number, name or description, status, contact, issue date and what they still need (receipt, category, VAT or any), newest first. Each row's \`kind\` says whether get_bill or get_supplier_credit opens it. ${PAGING} withNeedsCounts adds how many expenses that are not void need each, withCategories the categories that are on.`,
    input: searchBillsSchema,
    output: billSearchOutput,
    handler: async (ctx, args) => {
      const { kind, needs, withNeedsCounts, withCategories, ...input } = args;
      const { orgId } = ctx.principal;
      const page = await searchPage(ctx, {
        ...input,
        kinds: kind ? [kind] : ["bill", "supplier_credit"],
        where: needs && documentIssueConditions(orgId)[needs],
      });
      const ids = page.items.map((i) => i.id);
      const facts = await expenseFacts(ctx.db, orgId, ids);
      return {
        ...page,
        items: page.items.map((i) => ({ ...i, ...facts.get(i.id)! })),
        categories: withCategories
          ? await activeCategories(ctx.db, orgId)
          : undefined,
        needsCounts: withNeedsCounts
          ? await countExpenseIssues(orgId, ctx.db)
          : undefined,
      };
    },
  });
}
