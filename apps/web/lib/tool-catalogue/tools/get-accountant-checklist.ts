import { z } from "zod";
import {
  defaultPeriod,
  getMonthChecklist,
  isFuturePeriod,
  isValidPeriod,
  monthRange,
} from "@/lib/accountant-package";
import { REVENUE_BASIS } from "@/lib/reports";
import { syncCaveats } from "../connector-status";
import {
  buildMeta,
  metaSchema,
  type CaveatCode,
  type MetaSource,
} from "../meta";
import { todayInZone } from "../period";
import { sanitizeUntrusted, untrustedText } from "../sanitize";
import { defineCatalogueTool, ToolError } from "../types";

/** Rows returned per list. The counts are always exact. */
const MAX_ROWS = 50;

const EXCEPTION_KINDS = [
  "expense_missing_category",
  "expense_missing_vat",
  "unprocessed_source_record",
  "open_flag",
] as const;

const inputSchema = z.object({
  /** YYYY-MM. Default: last month in the user's time zone. */
  month: z.string().optional(),
});

const outputSchema = z.object({
  period: z.string(),
  monthStatus: z.enum(["open", "closed"]),
  counts: z.object({
    issued: z.number().int(),
    received: z.number().int(),
    missing: z.number().int(),
  }),
  /** True when the month has no issued and no received documents. */
  noDocuments: z.boolean(),
  /** Null when there are no documents: nothing to be complete. */
  allFilesPresent: z.boolean().nullable(),
  missing: z
    .array(
      z.object({
        section: z.enum(["issued", "received"]),
        documentType: z.enum(["invoice", "credit-note", "expense"]),
        documentId: z.string(),
        date: z.string(),
        counterparty: untrustedText(80).nullable(),
        number: untrustedText(50).nullable(),
      }),
    )
    .max(MAX_ROWS),
  exceptions: z.object({
    byKind: z.object({
      expense_missing_category: z.number().int(),
      expense_missing_vat: z.number().int(),
      unprocessed_source_record: z.number().int(),
      open_flag: z.number().int(),
    }),
    total: z.number().int(),
    /** Ids and dates only; names come from list_expense_exceptions. */
    rows: z
      .array(
        z.object({
          kind: z.enum(EXCEPTION_KINDS),
          expenseId: z.string().nullable(),
          invoiceId: z.string().nullable(),
          inboundDocumentId: z.string().nullable(),
          flagId: z.string().nullable(),
          date: z.string().nullable(),
        }),
      )
      .max(MAX_ROWS),
  }),
  meta: metaSchema,
});

export const getAccountantChecklist = defineCatalogueTool({
  name: "get_accountant_checklist",
  title: "Accountant checklist for a month",
  description:
    "What the accountant page shows for one month: how many issued and received documents there are, which have no file (missing), and other open problems (missing category, possibly missing VAT, unprocessed tax-office records, open flags). " +
    "Optional month as YYYY-MM (default last month by UTC, as on the page; never a future month). " +
    `counts and exceptions.byKind are exact; missing and exceptions.rows list the first ${MAX_ROWS} only. ` +
    "noDocuments true means nothing is recorded for the month: say so, never 'all complete'. monthStatus open means the month has not ended and the list can still grow. " +
    "It only reads: it never builds or shares a package and returns no link or password. Documents that no connector has brought in yet are not counted: read meta.caveats. meta.basis does not apply.",
  inputSchema,
  outputSchema,
  annotations: {
    readOnlyHint: true,
    openWorldHint: false,
    idempotentHint: true,
  },
  handler: async (ctx, input) => {
    // Like the page, any signed-in role of the organisation may read this.
    // Only sharing a package is limited to owners and admins, and it is not here.
    // The default month and the future check use the page's rule (the UTC
    // month), so the tool and /accountant agree at the same moment.
    const now = ctx.now();
    const today = todayInZone(now, ctx.timeZone);
    const period = input.month ?? defaultPeriod(now);
    if (!isValidPeriod(period)) {
      throw new ToolError("invalid_input", "month must be YYYY-MM");
    }
    if (isFuturePeriod(period, now)) {
      throw new ToolError("invalid_input", "month is in the future");
    }

    const checklist = await getMonthChecklist(ctx.orgId, period);
    const isOpen = today <= monthRange(period).to;

    const byKind = {
      expense_missing_category: 0,
      expense_missing_vat: 0,
      unprocessed_source_record: 0,
      open_flag: 0,
    };
    const exceptionRows: z.output<typeof outputSchema>["exceptions"]["rows"] =
      [];
    for (const e of checklist.exceptions) {
      if (!(e.kind in byKind)) continue;
      const kind = e.kind as (typeof EXCEPTION_KINDS)[number];
      byKind[kind] += 1;
      if (exceptionRows.length < MAX_ROWS) {
        exceptionRows.push({
          kind,
          expenseId: e.expenseId,
          invoiceId: e.invoiceId,
          inboundDocumentId: e.inboundDocumentId,
          flagId: e.flagId,
          date: e.date,
        });
      }
    }

    const missing = checklist.missing.slice(0, MAX_ROWS).map((m) => ({
      ...m,
      counterparty: m.counterparty ? sanitizeUntrusted(m.counterparty) : null,
      number: m.number ? sanitizeUntrusted(m.number, 50) : null,
    }));
    const sourced = checklist.missing.filter(
      (m) => m.documentType !== "credit-note",
    );
    const sources: MetaSource[] = missing
      .filter((m) => m.documentType !== "credit-note")
      .map((m) => ({
        type: m.documentType === "invoice" ? "invoice" : "expense",
        id: m.documentId,
        label: m.number ?? m.documentId,
      }));

    const { issued, received } = checklist.counts;
    const noDocuments = issued === 0 && received === 0;
    const caveats: CaveatCode[] = [...(await syncCaveats(ctx))];
    if (isOpen) caveats.push("month_open");

    return {
      period,
      monthStatus: isOpen ? ("open" as const) : ("closed" as const),
      counts: checklist.counts,
      noDocuments,
      allFilesPresent: noDocuments ? null : checklist.counts.missing === 0,
      missing,
      exceptions: {
        byKind,
        total: Object.values(byKind).reduce((a, b) => a + b, 0),
        rows: exceptionRows,
      },
      meta: await buildMeta(
        ctx,
        REVENUE_BASIS,
        sources,
        sourced.length,
        caveats,
      ),
    };
  },
});
