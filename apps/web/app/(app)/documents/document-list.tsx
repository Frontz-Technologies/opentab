import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { FormatMoneyOptions } from "@/lib/currency";
import { formatAmount } from "./format-amount";
import type { DocumentRow } from "@/lib/documents";
import { DocumentBadges } from "./document-badges";

/** Shown where a source row has no value yet (for example no date). */
const DASH = "-";

function hrefFor(row: DocumentRow): string | null {
  if (row.type === "expense") return `/expenses/${row.id}`;
  if (row.type === "invoice") return `/invoices/${row.id}`;
  return null;
}

/** A long value with no spaces is cut in a table cell; the full text is the title. */
const CUT = "block max-w-[16rem] truncate";
/** On a card the same value wraps at any letter instead. */
const WRAP = "min-w-0 [overflow-wrap:anywhere]";

function Cell({
  row,
  children,
  className,
}: {
  row: DocumentRow;
  children: string;
  className: string;
}) {
  const href = hrefFor(row);
  return href ? (
    <Link
      href={href}
      title={children}
      className={`font-medium hover:underline ${className}`}
    >
      {children}
    </Link>
  ) : (
    <span title={children} className={`font-medium ${className}`}>
      {children}
    </span>
  );
}

/** The "All" tab: a table from `md` up, stacked cards on a phone. */
export async function DocumentList({
  rows,
  filtered,
  numberFormat,
}: {
  rows: DocumentRow[];
  /** A direction or date filter is active. */
  filtered: boolean;
  numberFormat: FormatMoneyOptions["numberFormat"];
}) {
  const t = await getTranslations("documents");
  const locale = await getLocale();
  if (rows.length === 0) {
    return (
      <p className="py-12 text-center text-on-surface/60">
        {t(filtered ? "empty.filtered" : "empty.all")}
      </p>
    );
  }
  const money = (row: DocumentRow) =>
    row.amount === null
      ? DASH
      : formatAmount(row.amount, row.currency, numberFormat);
  const label = (row: DocumentRow) =>
    row.number ?? row.fileName ?? t(`type.${row.type}`);

  return (
    <div className="overflow-x-auto">
      <ul className="flex flex-col gap-3 md:hidden">
        {rows.map((row) => (
          <li
            key={`${row.type}:${row.id}`}
            className="rounded-xl border border-on-surface/10 p-4"
          >
            <div className="flex items-start justify-between gap-3">
              <Cell row={row} className={WRAP}>
                {label(row)}
              </Cell>
              <span className="shrink-0 tabular-nums">{money(row)}</span>
            </div>
            <p className={`mt-1 text-sm text-on-surface/60 ${WRAP}`}>
              {[row.date ?? DASH, row.counterparty, t(`type.${row.type}`)]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="mt-2">
              <DocumentBadges badges={row.badges} />
            </div>
          </li>
        ))}
      </ul>
      <table className="hidden w-full text-sm md:table">
        <thead>
          <tr className="border-b border-on-surface/10 text-left text-on-surface/60">
            <th className="py-2 pr-4 font-medium">{t("columns.date")}</th>
            <th className="py-2 pr-4 font-medium">{t("columns.type")}</th>
            <th className="py-2 pr-4 font-medium">{t("columns.number")}</th>
            <th className="py-2 pr-4 font-medium">
              {t("columns.counterparty")}
            </th>
            <th className="py-2 pr-4 text-right font-medium">
              {t("columns.amount")}
            </th>
            <th className="py-2 font-medium">{t("columns.foundIn")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={`${row.type}:${row.id}`}
              className="border-b border-on-surface/5"
            >
              <td className="py-3 pr-4">{row.date ?? DASH}</td>
              <td className="py-3 pr-4">{t(`type.${row.type}`)}</td>
              <td className="py-3 pr-4">
                <Cell row={row} className={CUT}>
                  {label(row)}
                </Cell>
              </td>
              <td className="py-3 pr-4">
                <span title={row.counterparty ?? undefined} className={CUT}>
                  {row.counterparty ?? DASH}
                </span>
              </td>
              <td className="py-3 pr-4 text-right tabular-nums">
                {money(row)}
              </td>
              <td className="py-3">
                <DocumentBadges badges={row.badges} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
