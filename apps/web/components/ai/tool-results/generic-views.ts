import { z } from "zod";
import { labelOrFallback, safeHref } from "./labels";
import { metaView, type CardMeta } from "./views";

// One small view per tool for the generic card: it reads only the fields the
// card shows and maps them to `GenericCard`. A new tool needs a view here (or
// its own card), or the contract test fails. `t` is a translation key under
// `ai.tool.card`; `text` comes from the books and is shown as plain text only.

export type Text = { t: string } | { text: string } | { date: string };
export type Cell =
  | { kind: "money"; amount: number; currency: string }
  | { kind: "count"; value: number }
  | { kind: "time"; iso: string }
  | { kind: "text"; value: string };

export type GenericCard = {
  title: string;
  period?: { start: string; end: string };
  /** Headline figures. `estimate` puts "rough estimate" beside the figure. */
  figures: { label: string; cell: Cell; estimate?: boolean }[];
  rows: {
    label: Text;
    detail: Text[];
    cell?: Cell;
    href?: string | null;
  }[];
  /** All rows the tool found, when more than `rows` holds. */
  totalRows?: number;
  notes: { key: string; count?: number; values?: Record<string, number> }[];
  /** False when the tool output is not about amounts by a date basis. */
  showBasis?: boolean;
  meta: CardMeta;
};

const date = z.iso.date();
const money = (amount: number, currency: string): Cell => ({
  kind: "money",
  amount,
  currency,
});
const count = (value: number): Cell => ({ kind: "count", value });
const book = (v: string | null | undefined, fallback: string): Text =>
  v ? { text: v } : { t: fallback };

/** A stored decimal string as a money cell; text when it is not a number; none when empty. */
function amountCell(amount: string | null, currency: string | null) {
  if (amount === null || amount.trim() === "") return undefined;
  return currency && Number.isFinite(Number(amount))
    ? money(Number(amount), currency)
    : ({ kind: "text", value: amount } as const);
}

const ISSUE_KINDS = [
  "missing_receipt",
  "missing_category",
  "missing_vat",
  "received_missing_pdf",
  "open_flag",
] as const;

export const exceptionsView = z
  .object({
    period: z.object({ start: date, end: date }).nullable(),
    counts: z.object({ distinctExpenses: z.number().int() }),
    expenses: z.array(
      z.object({
        id: z.string(),
        number: z.string(),
        supplier: z.string().nullable(),
        total: z.number(),
        issues: z.array(z.enum(ISSUE_KINDS)),
      }),
    ),
    page: z.object({ total: z.number().int() }),
    meta: metaView,
  })
  .transform(
    (d): GenericCard => ({
      title: "exceptions.title",
      period: d.period ?? undefined,
      figures: [
        {
          label: "exceptions.expenses",
          cell: count(d.counts.distinctExpenses),
        },
      ],
      rows: d.expenses.map((e) => ({
        label: book(labelOrFallback(e.supplier, e.number), "unnamed"),
        detail: e.issues.map((i) => ({ t: `exceptions.kind.${i}` })),
        cell: money(e.total, d.meta.currency),
        href: safeHref({ type: "expense", id: e.id }),
      })),
      totalRows: d.page.total,
      notes: [],
      meta: d.meta,
    }),
  );

export const vatView = z
  .object({
    status: z.enum(["ok", "not_vat_registered", "unsupported_country"]),
    period: z.object({ start: date, end: date }),
    figures: z
      .object({
        totalOutput: z.number(),
        totalInput: z.number(),
        netPayable: z.number(),
        direction: z.enum(["payable", "credit", "zero"]),
      })
      .nullable(),
    dataGaps: z
      .object({
        expensesMissingVat: z.number().int(),
        unprocessedSourceRecords: z.number().int(),
        openFlags: z.number().int(),
      })
      .nullable(),
    meta: metaView,
  })
  .transform((d): GenericCard => {
    const { currency } = d.meta;
    const f = d.figures;
    const gaps = d.dataGaps;
    return {
      title: "vat.title",
      period: d.period,
      showBasis: false,
      figures: f
        ? [
            { label: "vat.output", cell: money(f.totalOutput, currency) },
            { label: "vat.input", cell: money(f.totalInput, currency) },
            {
              label: `vat.net.${f.direction}`,
              cell: money(Math.abs(f.netPayable), currency),
            },
          ]
        : [],
      rows: [],
      notes: [
        ...(d.status === "ok" ? [] : [{ key: `vat.status.${d.status}` }]),
        ...(gaps?.expensesMissingVat
          ? [{ key: "vat.gapMissingVat", count: gaps.expensesMissingVat }]
          : []),
        ...(gaps?.unprocessedSourceRecords
          ? [{ key: "vat.gapRecords", count: gaps.unprocessedSourceRecords }]
          : []),
        ...(gaps?.openFlags
          ? [{ key: "vat.gapFlags", count: gaps.openFlags }]
          : []),
      ],
      meta: d.meta,
    };
  });

export const syncView = z
  .object({
    connectors: z.array(
      z.object({
        kind: z.enum(["mydata_received", "mydata_transmitted", "mailbox"]),
        state: z.enum(["ok", "error", "never_synced"]),
        lastSuccessAt: z.iso.datetime().nullable(),
      }),
    ),
    summary: z.object({
      configured: z.number().int(),
      neverSynced: z.number().int(),
      withErrors: z.number().int(),
    }),
    meta: metaView,
  })
  .transform(
    (d): GenericCard => ({
      title: "sync.title",
      showBasis: false,
      figures: [
        { label: "sync.configured", cell: count(d.summary.configured) },
        { label: "sync.errors", cell: count(d.summary.withErrors) },
        { label: "sync.never", cell: count(d.summary.neverSynced) },
      ],
      rows: d.connectors.map((c) => ({
        label: { t: `sync.kind.${c.kind}` },
        detail: [{ t: `sync.state.${c.state}` }],
        cell: c.lastSuccessAt
          ? { kind: "time", iso: c.lastSuccessAt }
          : undefined,
      })),
      notes: [],
      meta: d.meta,
    }),
  );

export const searchView = z
  .object({
    documents: z.array(
      z.object({
        type: z.enum(["expense", "invoice", "source"]),
        id: z.string(),
        date: date.nullable(),
        number: z.string().nullable(),
        counterparty: z.string().nullable(),
        amount: z.string().nullable(),
        currency: z.string().nullable(),
      }),
    ),
    meta: metaView,
  })
  .transform(
    (d): GenericCard => ({
      title: "search.title",
      showBasis: false,
      figures: [],
      rows: d.documents.map((x) => ({
        label: book(labelOrFallback(x.counterparty, x.number ?? ""), "unnamed"),
        detail: [
          { t: `search.type.${x.type}` },
          ...(x.date ? [{ date: x.date }] : []),
        ],
        cell: amountCell(x.amount, x.currency),
        href: safeHref(x),
      })),
      notes: [],
      meta: d.meta,
    }),
  );

const taxScenario = z.object({ setAsideNow: z.number() });

export const taxView = z
  .object({
    status: z.enum([
      "ok",
      "needs_settings",
      "entity_not_supported",
      "rules_not_available",
      "currency_not_supported",
      "unsupported_country",
    ]),
    yearToDate: z.object({ from: date, to: date, profit: z.number() }),
    /** Optional: older chat outputs have neither. */
    taxYear: z.number().int().optional(),
    rules: z.object({ year: z.number().int().nullable() }).optional(),
    scenarios: z
      .object({
        yearToDate: taxScenario,
        annualised: taxScenario.nullable(),
      })
      .nullable(),
    meta: metaView,
  })
  .transform((d): GenericCard => {
    const { currency } = d.meta;
    const s = d.scenarios;
    return {
      title: "tax.title",
      period: { start: d.yearToDate.from, end: d.yearToDate.to },
      showBasis: false,
      figures: [
        { label: "tax.profit", cell: money(d.yearToDate.profit, currency) },
        ...(s
          ? [
              {
                label: "tax.setAsideToDate",
                cell: money(s.yearToDate.setAsideNow, currency),
                estimate: true,
              },
            ]
          : []),
        ...(s?.annualised
          ? [
              {
                label: "tax.setAsideYear",
                cell: money(s.annualised.setAsideNow, currency),
                estimate: true,
              },
            ]
          : []),
      ],
      rows: [],
      notes: [
        ...(d.status === "ok" ? [] : [{ key: `tax.status.${d.status}` }]),
        ...(d.status === "ok" &&
        d.rules?.year != null &&
        d.taxYear !== undefined &&
        d.rules.year < d.taxYear
          ? [
              {
                key: "tax.rulesFallback",
                values: { rulesYear: d.rules.year, taxYear: d.taxYear },
              },
            ]
          : []),
        { key: "tax.estimateNote" },
      ],
      meta: d.meta,
    };
  });

/** "2026-06" as its first and last day. */
function monthBounds(period: string) {
  const [y, m] = period.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${period}-01`,
    end: `${period}-${String(last).padStart(2, "0")}`,
  };
}

export const checklistView = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    counts: z.object({
      issued: z.number().int(),
      received: z.number().int(),
      missing: z.number().int(),
      unmatched: z.number().int(),
    }),
    noDocuments: z.boolean(),
    missing: z.array(
      z.object({
        section: z.enum(["issued", "received", "unmatched"]),
        documentType: z.string(),
        documentId: z.string(),
        date,
        counterparty: z.string().nullable(),
        number: z.string().nullable(),
      }),
    ),
    meta: metaView,
  })
  .transform(
    (d): GenericCard => ({
      title: "checklist.title",
      period: monthBounds(d.period),
      showBasis: false,
      figures: [
        { label: "checklist.issued", cell: count(d.counts.issued) },
        { label: "checklist.received", cell: count(d.counts.received) },
        { label: "checklist.missing", cell: count(d.counts.missing) },
        ...(d.counts.unmatched > 0
          ? [{ label: "checklist.unmatched", cell: count(d.counts.unmatched) }]
          : []),
      ],
      rows: d.missing.map((m) => ({
        label: book(labelOrFallback(m.counterparty, m.number ?? ""), "unnamed"),
        detail: [{ t: `checklist.section.${m.section}` }, { date: m.date }],
        href: safeHref({ type: m.documentType, id: m.documentId }),
      })),
      totalRows: d.counts.missing,
      notes: d.noDocuments ? [{ key: "checklist.noDocuments" }] : [],
      meta: d.meta,
    }),
  );
