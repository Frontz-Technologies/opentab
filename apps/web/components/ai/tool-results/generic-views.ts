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
  notes: { key: string; count?: number }[];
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
