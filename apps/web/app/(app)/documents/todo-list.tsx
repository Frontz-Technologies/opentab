import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { formatMoney } from "@/lib/currency";
import type { ExceptionView } from "@/lib/documents";
import { ExceptionActions } from "./exception-actions";

/** The translation key of a row's kind: open flags are told apart by flag kind. */
function kindKey(row: ExceptionView): string {
  if (row.kind !== "open_flag") return row.kind;
  return row.flagKind === "amount_mismatch" ||
    row.flagKind === "possible_duplicate"
    ? row.flagKind
    : "other_flag";
}

const GROUP_ORDER = [
  "amount_mismatch",
  "possible_duplicate",
  "other_flag",
  "unprocessed_source_record",
  "expense_missing_vat",
  "expense_missing_category",
  "expense_missing_receipt",
  "received_missing_pdf",
  "issued_missing_pdf",
];

function hrefFor(row: ExceptionView): string | null {
  if (row.expenseId) return `/expenses/${row.expenseId}`;
  if (row.invoiceId) return `/invoices/${row.invoiceId}`;
  return null;
}

/** The "To do" tab: exceptions grouped by kind, each with its actions. */
export async function TodoList({ rows }: { rows: ExceptionView[] }) {
  const t = await getTranslations("documents");
  const locale = await getLocale();
  if (rows.length === 0) {
    return (
      <p className="py-12 text-center text-on-surface/60">{t("empty.todo")}</p>
    );
  }

  const groups = GROUP_ORDER.map((key) => ({
    key,
    rows: rows.filter((r) => kindKey(r) === key),
  })).filter((g) => g.rows.length > 0);

  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`todo-${group.key}`}>
          <h2 id={`todo-${group.key}`} className="text-base font-semibold">
            {t(`todo.kind.${group.key}`)}
          </h2>
          <p className="mb-3 text-sm text-on-surface/60">
            {t(`todo.hint.${group.key}`)}
          </p>
          <ul className="flex flex-col gap-3">
            {group.rows.map((row) => {
              const href = hrefFor(row);
              const title =
                row.number ??
                row.fileName ??
                row.counterparty ??
                row.date ??
                "-";
              const flag = row.flagDetail;
              return (
                <li
                  key={`${row.kind}:${row.flagId ?? row.expenseId ?? row.invoiceId ?? row.inboundDocumentId}`}
                  className="flex flex-col gap-3 rounded-xl border border-on-surface/10 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    {href ? (
                      <Link href={href} className="font-medium hover:underline">
                        {title}
                      </Link>
                    ) : (
                      <span className="font-medium">{title}</span>
                    )}
                    <p className="text-sm text-on-surface/60">
                      {[
                        row.date,
                        row.counterparty,
                        row.amount
                          ? formatMoney(row.amount, row.currency, locale)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {row.flagKind === "amount_mismatch" && flag ? (
                      <p className="text-sm">
                        {flag.canonicalAmount
                          ? t("todo.yourAmount", {
                              amount: formatMoney(
                                flag.canonicalAmount,
                                row.currency,
                                locale,
                              ),
                            })
                          : null}
                        {" · "}
                        {flag.documentAmount
                          ? t("todo.sourceAmount", {
                              amount: formatMoney(
                                flag.documentAmount,
                                row.currency,
                                locale,
                              ),
                            })
                          : null}
                      </p>
                    ) : null}
                  </div>
                  <ExceptionActions
                    kind={row.kind}
                    flagId={row.flagId}
                    flagKind={row.flagKind}
                    expenseId={row.expenseId}
                    inboundDocumentId={row.inboundDocumentId}
                    draftBlockedBy={row.draftBlockedBy}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
