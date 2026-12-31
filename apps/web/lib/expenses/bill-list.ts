import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  contacts,
  documents,
  expenseCategories,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  PURCHASE_KINDS,
  creditedSql,
  openBalanceSql,
  paymentState,
} from "@/lib/books";
import { documentIssueConditions } from "@/lib/documents";
import { escapeLike, foldSearchText, foldSql } from "@/lib/text-search";
import {
  NEED_KINDS,
  type BillChip,
  type BillNeed,
  type BillNeedFilter,
} from "./bill-chips";

export type BillState = ReturnType<typeof paymentState> | "credit" | "void";

export interface BillRow {
  /** A payment made by the words of a file stands. */
  paidByFile: boolean;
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
    sql`${foldSql(documents.notes)} like ${like}`,
    sql`${foldSql(documents.counterpartyName)} like ${like}`,
    sql`${foldSql(contacts.displayName)} like ${like}`,
  );
}

/** What the badge of an expense says; `payment` is read for a bill only. */
export function billState(
  doc: { kind: string; status: string },
  payment: () => ReturnType<typeof paymentState>,
): BillState {
  if (doc.status === "void") return "void";
  return doc.kind === "bill" ? payment() : "credit";
}

/** One page of the expense list: bills and supplier credits, newest first. */
export async function listBills(
  db: Db,
  orgId: string,
  input: BillListInput,
): Promise<{ rows: BillRow[]; total: number }> {
  const { chip, needs } = input;
  const where = and(
    purchases(orgId),
    chipCondition(chip),
    needs ? needCondition(orgId, needs) : undefined,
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
        credited: sql<string>`${creditedSql()}`,
        receipt: need("receipt"),
        category: need("category"),
        vat: need("vat"),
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
    ({ status, paidTotal, open, credited, receipt, category, vat, ...row }) => {
      const state = billState({ kind: row.kind, status }, () =>
        paymentState({
          payableTotal: row.total,
          paidTotal,
          openBalance: open,
          credited,
        }),
      );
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
