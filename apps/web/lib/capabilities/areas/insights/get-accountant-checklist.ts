import { z } from "zod";
import {
  defaultPeriod,
  getMonthChecklist,
  isFuturePeriod,
  isValidPeriod,
  monthRange,
} from "@/lib/accountant-package";
import { KINDS } from "@/lib/books";
import { syncCaveats } from "./connector-status";
import {
  buildMeta,
  metaSchema,
  type CaveatCode,
  type MetaSource,
} from "./meta";
import { todayInZone } from "@/lib/reports";
import { sanitizeUntrusted, untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
import { CapabilityError } from "../../core/errors";

/** Rows returned per list. The counts are always exact. */
const MAX_ROWS = 15;

const EXCEPTION_KINDS = [
  "expense_missing_category",
  "expense_missing_vat",
  "open_flag",
] as const;

const inputSchema = z.strictObject({
  /** YYYY-MM. Default: last month in the user's time zone. */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM")
    .optional(),
});

const fileRow = z.object({
  section: z.enum(["issued", "received", "unmatched"]),
  documentType: z.enum(["invoice", "credit-note", "expense", "source-record"]),
  documentId: z.string(),
  date: z.string(),
  counterparty: untrustedText(80).nullable(),
  number: untrustedText(50).nullable(),
});

const outputSchema = z.object({
  period: z.string(),
  monthStatus: z.enum(["open", "closed"]),
  counts: z.object({
    issued: z.number().int(),
    received: z.number().int(),
    missing: z.number().int(),
    /** Tax-office invoices without a file: nothing to add. */
    unavailable: z.number().int(),
    /** Tax-office records that never became an invoice or expense. */
    unmatched: z.number().int(),
  }),
  /** True when the month has no issued, received or unmatched documents. */
  noDocuments: z.boolean(),
  /** Null when there is nothing to check. False while a file or a record is open. */
  allFilesPresent: z.boolean().nullable(),
  missing: z.array(fileRow).max(MAX_ROWS),
  /** Tax-office records of the month that never became a document. */
  unmatched: z.array(fileRow).max(MAX_ROWS),
  exceptions: z.object({
    byKind: z.object({
      expense_missing_category: z.number().int(),
      expense_missing_vat: z.number().int(),
      open_flag: z.number().int(),
    }),
    total: z.number().int(),
    /**
     * Ids and dates only. Names of expenses come from
     * list_expense_exceptions.
     */
    rows: z
      .array(
        z.object({
          kind: z.enum(EXCEPTION_KINDS),
          documentId: z.string().nullable(),
          documentKind: z.enum(KINDS).nullable(),
          inboxItemId: z.string().nullable(),
          flagId: z.string().nullable(),
          date: z.string().nullable(),
        }),
      )
      .max(MAX_ROWS),
  }),
  meta: metaSchema,
});

export const getAccountantChecklist = defineCapability({
  name: "get_accountant_checklist",
  entity: "insight",
  operation: "act",
  action: "get_accountant_checklist",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Accountant checklist for a month",
  description:
    "What the accountant page shows for one month: how many issued and received documents there are, which have no file (missing), and other open problems (missing category, possibly missing VAT, open flags). " +
    "Optional month as YYYY-MM (default last month in the user's time zone, see meta.timeZone; never a future month). " +
    `counts and exceptions.byKind are exact; missing, unmatched and exceptions.rows list the first ${MAX_ROWS} only, so say how many more there are from the counts. ` +
    "Drafts and cancelled documents are left out. counts.unavailable (tax-office invoices without a file) needs no action; counts.unmatched is tax-office records that never became a document, still to check. counts.unmatched tax-office records are still to check and are listed in unmatched. noDocuments true means no issued, received or unmatched documents: say so, never 'all complete'. allFilesPresent is true only when no file is missing and no record is left to check. " +
    "Each exceptions row names its document as documentId, with documentKind. " +
    "expense_missing_vat is a guess: say 'possibly missing VAT'. open_flag counts open flags on this month's documents. monthStatus open means the month has not ended and the list can still grow. " +
    "It only reads: it never builds or shares a package and returns no link or password. Documents that no connector has brought in yet are not counted: read meta.caveats. meta.basis is null.",
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    // Any role may read this, as on the page.
    const today = todayInZone(ctx.now(), ctx.org.timeZone);
    const period = input.month ?? defaultPeriod(today);
    if (!isValidPeriod(period)) {
      throw new CapabilityError("invalid_input", "month must be YYYY-MM");
    }
    if (isFuturePeriod(period, today)) {
      throw new CapabilityError("invalid_input", "month is in the future");
    }

    const checklist = await getMonthChecklist(
      ctx.principal.orgId,
      period,
      ctx.db,
    );
    const isOpen = today <= monthRange(period).to;

    const byKind = {
      expense_missing_category: 0,
      expense_missing_vat: 0,
      open_flag: 0,
    };
    const exceptionRows: z.output<typeof outputSchema>["exceptions"]["rows"] =
      [];
    // A stable order, so "the first MAX_ROWS" is the same on every call.
    const ordered = [...checklist.exceptions].sort(
      (a, b) =>
        (a.date ?? "").localeCompare(b.date ?? "") ||
        a.kind.localeCompare(b.kind) ||
        (a.documentId ?? a.inboxItemId ?? a.flagId ?? "").localeCompare(
          b.documentId ?? b.inboxItemId ?? b.flagId ?? "",
        ),
    );
    for (const e of ordered) {
      if (!(e.kind in byKind)) continue;
      const kind = e.kind as (typeof EXCEPTION_KINDS)[number];
      byKind[kind] += 1;
      if (exceptionRows.length < MAX_ROWS) {
        exceptionRows.push({
          kind,
          documentId: e.documentId,
          documentKind: e.documentKind,
          inboxItemId: e.inboxItemId,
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
    const unmatched = checklist.unmatched.slice(0, MAX_ROWS).map((m) => ({
      ...m,
      counterparty: m.counterparty ? sanitizeUntrusted(m.counterparty) : null,
      number: m.number ? sanitizeUntrusted(m.number, 50) : null,
    }));
    const missingWithSource = checklist.missing.filter(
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
    const noDocuments =
      issued === 0 && received === 0 && checklist.counts.unmatched === 0;
    const caveats: CaveatCode[] = [...(await syncCaveats(ctx))];
    if (byKind.expense_missing_vat > 0) caveats.push("missing_vat_is_a_guess");
    if (isOpen) caveats.push("month_open");

    return {
      period,
      monthStatus: isOpen ? ("open" as const) : ("closed" as const),
      counts: checklist.counts,
      noDocuments,
      allFilesPresent: noDocuments
        ? null
        : checklist.counts.missing === 0 && checklist.counts.unmatched === 0,
      missing,
      unmatched,
      exceptions: {
        byKind,
        total: Object.values(byKind).reduce((a, b) => a + b, 0),
        rows: exceptionRows,
      },
      meta: await buildMeta(
        ctx,
        null,
        sources,
        missingWithSource.length,
        caveats,
      ),
    };
  },
});
