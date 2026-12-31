import type { Db } from "@opentab/db";
import { z } from "zod";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { contacts, documents } from "@opentab/db/schema";
import { Money, PURCHASE_KINDS } from "@/lib/books";
import { listExceptions } from "@/lib/documents";
import { expenseBasis } from "@/lib/reports";
import { syncCaveats } from "./connector-status";
import { metaSchema, buildMeta, type CaveatCode } from "./meta";
import { PERIOD_PRESETS } from "@/lib/reports";
import { sanitizeUntrusted, untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
import type { ExecutionContext } from "../../core/context";
import {
  EXPENSE_ISSUE_KINDS,
  groupByExpense,
  type ExpenseIssueKind,
} from "./exception-groups";
import { periodFor, roundMoney } from "./shared";

const MAX_LIMIT = 50;
const MAX_OFFSET = 5000;
/** Expense ids per query, so one statement never carries thousands of binds. */
const ID_CHUNK = 1000;

const kindSchema = z.enum(EXPENSE_ISSUE_KINDS);

const inputSchema = z.strictObject({
  period: z.enum(PERIOD_PRESETS).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  kinds: z.array(kindSchema).max(EXPENSE_ISSUE_KINDS.length).optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).default(25),
  offset: z.number().int().min(0).max(MAX_OFFSET).default(0),
});

const outputSchema = z.object({
  /** Null when the whole history was checked. */
  period: z
    .object({
      preset: z.enum(PERIOD_PRESETS),
      start: z.iso.date(),
      end: z.iso.date(),
    })
    .nullable(),
  currency: z.string().length(3),
  counts: z.object({
    byKind: z.object({
      missing_receipt: z.number().int(),
      missing_category: z.number().int(),
      missing_vat: z.number().int(),
      received_missing_pdf: z.number().int(),
      open_flag: z.number().int(),
    }),
    distinctExpenses: z.number().int(),
  }),
  expenses: z.array(
    z.object({
      id: z.string(),
      /** The supplier's own number; null when the paper has none. */
      number: untrustedText(50).nullable(),
      supplier: untrustedText(80).nullable(),
      date: z.iso.date(),
      /** In the base currency; a supplier credit is negative. */
      total: z.number(),
      currency: z.string().length(3),
      totalOriginal: z.number(),
      issues: z.array(kindSchema),
    }),
  ),
  page: z.object({
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    hasMore: z.boolean(),
  }),
  meta: metaSchema,
});

type ExpenseInfo = {
  id: string;
  number: string | null;
  supplier: string | null;
  date: string;
  total: number;
  currency: string;
  totalOriginal: number;
};

async function readExpenses(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Map<string, ExpenseInfo>> {
  const found = new Map<string, ExpenseInfo>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const rows = await db
      .select({
        id: documents.id,
        kind: documents.kind,
        number: documents.number,
        name: documents.counterpartyName,
        contactName: contacts.displayName,
        date: documents.issueDate,
        // What the purchase cost: what is owed plus the tax held back.
        total: documents.payableTotal,
        withheld: documents.withholdingTotal,
        rate: documents.exchangeRate,
        currency: documents.currencyCode,
      })
      .from(documents)
      .leftJoin(
        contacts,
        and(
          eq(contacts.orgId, documents.orgId),
          eq(contacts.id, documents.contactId),
        ),
      )
      .where(
        and(
          eq(documents.orgId, orgId),
          inArray(documents.kind, [...PURCHASE_KINDS]),
          inArray(documents.id, ids.slice(i, i + ID_CHUNK)),
          isNull(documents.deletedAt),
          ne(documents.status, "void"),
        ),
      );
    for (const r of rows) {
      const gross = new Money(r.total).plus(r.withheld);
      const signed = Number(
        r.kind === "supplier_credit" ? gross.negated() : gross,
      );
      const supplier = r.name ?? r.contactName;
      found.set(r.id, {
        id: r.id,
        number: r.number ? sanitizeUntrusted(r.number, 50) : null,
        supplier: supplier ? sanitizeUntrusted(supplier) : null,
        date: r.date,
        total: roundMoney(signed * Number(r.rate)),
        currency: r.currency,
        totalOriginal: signed,
      });
    }
  }
  return found;
}

export const listExpenseExceptions = defineCapability({
  name: "list_expense_exceptions",
  entity: "insight",
  operation: "act",
  action: "list_expense_exceptions",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Expenses that need attention",
  description:
    "Expenses (supplier bills and supplier credits, a credit with a negative total) with a problem: missing_receipt (no file attached), missing_category, missing_vat, received_missing_pdf (received from a source without its PDF) and open_flag (an unresolved conflict). " +
    `Optional period (preset or custom from/to); leave it out to check all dates. kinds filters (default or empty: all), limit 1 to ${MAX_LIMIT} (default 25), offset for the next page. ` +
    "Each expense appears once with all its issues, newest first. counts are exact for the whole result, not only the page. " +
    "missing_vat is a guess (a domestic or unknown supplier with every line at 0% VAT) and may be correct: say 'possibly missing VAT'. " +
    "Documents that no connector has brought in yet cannot be listed: read meta.caveats.",
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    const db = ctx.db;
    // No kinds, or an empty list, means all kinds.
    const kinds: ExpenseIssueKind[] = input.kinds?.length
      ? input.kinds
      : [...EXPENSE_ISSUE_KINDS];
    const window =
      input.period || input.from || input.to
        ? periodFor(ctx, {
            ...input,
            period: input.period ?? "custom",
          })
        : null;

    const rows = await listExceptions(
      ctx.principal.orgId,
      { period: window ? { from: window.start, to: window.end } : undefined },
      db,
    );
    const grouped = groupByExpense(rows, kinds);
    const info = await readExpenses(db, ctx.principal.orgId, [
      ...grouped.keys(),
    ]);

    // An expense that vanished between the two reads is dropped, and an open
    // flag on an expense outside the period does not count in that period.
    const all = [...grouped]
      .map(([id, issues]) => ({ info: info.get(id), issues }))
      .filter(
        (e): e is { info: ExpenseInfo; issues: ExpenseIssueKind[] } =>
          e.info !== undefined &&
          (!window ||
            (e.info.date >= window.start && e.info.date <= window.end)),
      )
      .sort(
        (a, b) =>
          b.info.date.localeCompare(a.info.date) ||
          a.info.id.localeCompare(b.info.id),
      );

    const byKind = {
      missing_receipt: 0,
      missing_category: 0,
      missing_vat: 0,
      received_missing_pdf: 0,
      open_flag: 0,
    };
    for (const e of all) for (const k of e.issues) byKind[k] += 1;

    const page = all.slice(input.offset, input.offset + input.limit);
    const caveats: CaveatCode[] = [...(await syncCaveats(ctx))];
    if (byKind.missing_vat > 0) caveats.push("missing_vat_is_a_guess");

    return {
      period: window
        ? { preset: window.preset, start: window.start, end: window.end }
        : null,
      currency: ctx.org.baseCurrency,
      counts: { byKind, distinctExpenses: all.length },
      expenses: page.map((e) => ({ ...e.info, issues: e.issues })),
      page: {
        total: all.length,
        limit: input.limit,
        offset: input.offset,
        hasMore: input.offset + page.length < all.length,
      },
      meta: await buildMeta(
        ctx,
        // Each total is gross (total x exchange rate), whatever the VAT status.
        expenseBasis(false),
        page.map((e) => ({
          type: "expense" as const,
          id: e.info.id,
          label: e.info.number ?? e.info.supplier ?? e.info.date,
        })),
        all.length,
        caveats,
      ),
    };
  },
});
