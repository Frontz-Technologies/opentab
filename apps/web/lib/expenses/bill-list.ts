import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { contacts, documents, expenseCategories } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { PURCHASE_KINDS, openBalanceSql } from "@/lib/books";
import { documentIssueConditions } from "@/lib/documents";
import { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";

export const BILL_CHIPS = ["all", "unpaid", "paid", "void"] as const;
export type BillChip = (typeof BILL_CHIPS)[number];

const NEED_KINDS = ["receipt", "category", "vat"] as const;
export type BillNeed = (typeof NEED_KINDS)[number];
export type BillNeedFilter = BillNeed | "any";

export type BillState = "unpaid" | "partly_paid" | "paid" | "credit" | "void";

export interface BillRow {
  id: string;
  kind: string;
  number: string | null;
  /** The contact's name today, else the name on the document. */
  supplier: string | null;
  issueDate: string;
  /** Always positive; a supplier credit is shown with a minus. */
  total: string;
  currencyCode: string;
  exchangeRate: string;
  categoryName: string | null;
  state: BillState;
  /** Null where nothing is owed by the kind or status. */
  openBalance: string | null;
  /** The fixes this row still needs; filled only when the list is filtered by one. */
  needs: BillNeed[];
}

export interface BillListInput {
  chip: BillChip;
  needs?: BillNeedFilter;
  q?: string;
  from?: string;
  to?: string;
  offset?: number;
  limit?: number;
}

const purchases = (orgId: string) =>
  and(
    eq(documents.orgId, orgId),
    isNull(documents.deletedAt),
    inArray(documents.kind, [...PURCHASE_KINDS]),
  ) as SQL;

function needCondition(orgId: string, filter: BillNeedFilter): SQL {
  const c = documentIssueConditions(orgId);
  return filter === "any"
    ? (or(c.receipt, c.category, c.vat) as SQL)
    : c[filter];
}

function chipCondition(chip: BillChip): SQL | undefined {
  if (chip === "void") return eq(documents.status, "void");
  if (chip === "all") return ne(documents.status, "void");
  const open = openBalanceSql();
  const rest =
    chip === "unpaid"
      ? sql`${open} > 0`
      : sql`${open} = 0 and ${documents.paidTotal} > 0`;
  return and(eq(documents.kind, "bill"), eq(documents.status, "booked"), rest);
}

const supplierSql = sql<
  string | null
>`coalesce(${contacts.displayName}, ${documents.counterpartyName})`;

function searchCondition(q: string): SQL | undefined {
  const needle = foldSearchText(q.trim());
  if (!needle) return undefined;
  const like = `%${escapeLike(needle)}%`;
  return or(
    sql`${foldSql(documents.number)} like ${like}`,
    sql`${foldSql(documents.counterpartyName)} like ${like}`,
    sql`${foldSql(contacts.displayName)} like ${like}`,
  );
}

function stateOf(row: {
  kind: string;
  status: string;
  paidTotal: string;
  open: string;
}): BillState {
  if (row.status === "void") return "void";
  if (row.kind !== "bill") return "credit";
  if (Number(row.open) === 0) return "paid";
  return Number(row.paidTotal) > 0 ? "partly_paid" : "unpaid";
}

/** One page of the expense list: bills and supplier credits, newest first. */
export async function listBills(
  db: Db,
  orgId: string,
  input: BillListInput,
): Promise<{ rows: BillRow[]; total: number }> {
  const { chip, needs, from, to } = input;
  const where = and(
    purchases(orgId),
    chipCondition(chip),
    needs ? needCondition(orgId, needs) : undefined,
    from ? gte(documents.issueDate, from) : undefined,
    to ? lte(documents.issueDate, to) : undefined,
    searchCondition(input.q ?? ""),
  );
  const contactJoin = and(
    eq(contacts.orgId, documents.orgId),
    eq(contacts.id, documents.contactId),
  );
  const c = documentIssueConditions(orgId);
  const need = (kind: BillNeed) =>
    needs ? sql<boolean>`${c[kind]}` : sql<boolean>`false`;
  const [found, [{ total }]] = await Promise.all([
    db
      .select({
        id: documents.id,
        kind: documents.kind,
        status: documents.status,
        number: documents.number,
        supplier: supplierSql,
        issueDate: documents.issueDate,
        total: documents.payableTotal,
        paidTotal: documents.paidTotal,
        currencyCode: documents.currencyCode,
        exchangeRate: documents.exchangeRate,
        categoryName: expenseCategories.name,
        open: sql<string>`${openBalanceSql()}`,
        receipt: need("receipt"),
        category: need("category"),
        vat: need("vat"),
      })
      .from(documents)
      .leftJoin(contacts, contactJoin)
      .leftJoin(
        expenseCategories,
        and(
          eq(expenseCategories.orgId, documents.orgId),
          eq(expenseCategories.id, documents.categoryId),
        ),
      )
      .where(where)
      .orderBy(
        desc(documents.issueDate),
        desc(documents.createdAt),
        desc(documents.id),
      )
      .limit(input.limit ?? 25)
      .offset(input.offset ?? 0),
    db
      .select({ total: count() })
      .from(documents)
      .leftJoin(contacts, contactJoin)
      .where(where),
  ]);
  const rows = found.map(
    ({ status, paidTotal, open, receipt, category, vat, ...row }) => {
      const state = stateOf({ kind: row.kind, status, paidTotal, open });
      const has = { receipt, category, vat };
      return {
        ...row,
        state,
        openBalance: state === "credit" || state === "void" ? null : open,
        needs: NEED_KINDS.filter((k) => has[k]),
      };
    },
  );
  return { rows, total };
}

/** How many booked expenses need each fix, and how many need any. */
export async function countBillNeeds(
  db: Db,
  orgId: string,
): Promise<Record<BillNeedFilter, number>> {
  const filtered = (cond: SQL) =>
    sql<number>`count(*) filter (where ${cond})`.mapWith(Number);
  const [row] = await db
    .select({
      any: filtered(needCondition(orgId, "any")),
      receipt: filtered(needCondition(orgId, "receipt")),
      category: filtered(needCondition(orgId, "category")),
      vat: filtered(needCondition(orgId, "vat")),
    })
    .from(documents)
    .where(and(purchases(orgId), ne(documents.status, "void")));
  return row;
}
