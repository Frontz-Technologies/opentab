import { z } from "zod";
import { safeHref } from "./labels";
import { metaView, type CardMeta } from "./views";

// One small view per tool for the generic card. Each reads only the fields it
// shows and maps them to the same `GenericCard` shape, so the card has no
// per-tool code. A tool that is added later needs a view here (or its own
// card): the contract test fails until it has one.
//
// Keys (`t`) are translation keys under `ai.tool.card`; `text` is text from
// the books and is only ever shown as plain text.

export type Text = { t: string } | { text: string };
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
  notes: { key: string; count?: number }[];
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
        label: book(e.supplier || e.number, "unnamed"),
        detail: e.issues.map((i) => ({ t: `exceptions.kind.${i}` })),
        cell: money(e.total, d.meta.currency),
        href: safeHref({ type: "expense", id: e.id }),
      })),
      totalRows: d.page.total,
      notes: [],
      meta: d.meta,
    }),
  );

const vatRow = z.object({ label: z.string(), vatAmount: z.number() });

export const vatView = z
  .object({
    status: z.enum(["ok", "not_vat_registered", "unsupported_country"]),
    period: z.object({ start: date, end: date }),
    figures: z
      .object({
        outputVat: z.array(vatRow),
        inputVat: z.array(vatRow),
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
      })
      .nullable(),
    meta: metaView,
  })
  .transform((d): GenericCard => {
    const { currency } = d.meta;
    const f = d.figures;
    const gaps = d.dataGaps;
    const rows = (list: z.output<typeof vatRow>[], side: string) =>
      list.map((r) => ({
        label: { text: r.label },
        detail: [{ t: `vat.${side}` }],
        cell: money(r.vatAmount, currency),
      }));
    return {
      title: "vat.title",
      period: d.period,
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
      rows: f
        ? [...rows(f.outputVat, "output"), ...rows(f.inputVat, "input")]
        : [],
      notes: [
        ...(d.status === "ok" ? [] : [{ key: `vat.status.${d.status}` }]),
        ...(gaps?.expensesMissingVat
          ? [{ key: "vat.gapMissingVat", count: gaps.expensesMissingVat }]
          : []),
        ...(gaps?.unprocessedSourceRecords
          ? [{ key: "vat.gapRecords", count: gaps.unprocessedSourceRecords }]
          : []),
      ],
      meta: d.meta,
    };
  });

export const syncView = z
  .object({
    connectors: z.array(
      z.object({
        kind: z.string(),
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
        amount: z.string(),
        currency: z.string().nullable(),
      }),
    ),
    meta: metaView,
  })
  .transform(
    (d): GenericCard => ({
      title: "search.title",
      figures: [],
      rows: d.documents.map((x) => ({
        label: book(x.counterparty || x.number, "unnamed"),
        detail: [
          { t: `search.type.${x.type}` },
          ...(x.date ? [{ text: x.date }] : []),
        ],
        cell:
          x.currency && Number.isFinite(Number(x.amount))
            ? money(Number(x.amount), x.currency)
            : { kind: "text", value: x.amount },
        href: safeHref(x),
      })),
      notes: [],
      meta: d.meta,
    }),
  );
