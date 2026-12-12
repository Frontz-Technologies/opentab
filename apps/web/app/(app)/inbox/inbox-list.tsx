import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { FormatMoneyOptions } from "@/lib/currency";
import { formatAmount } from "../documents/format-amount";
import { Inbox } from "lucide-react";
import { groupKey, type ExceptionView } from "@/lib/documents";
import { cn } from "@/lib/utils";
import { ExceptionActions } from "../documents/exception-actions";

function hrefFor(row: ExceptionView): string | null {
  if (row.expenseId) return `/expenses/${row.expenseId}`;
  if (row.invoiceId) return `/invoices/${row.invoiceId}`;
  return null;
}

/** Flags use the warning chip, source records the neutral secondary one. */
const CHIP_CLASS = {
  flag: "bg-warning/15 text-warning",
  record: "bg-secondary-container text-on-secondary-container",
} as const;

/**
 * The Inbox: one flat list of open flags and unmatched source records, each
 * with its actions. An accountant only reads, so gets no buttons.
 */
export async function InboxList({
  rows,
  canEdit,
  numberFormat,
}: {
  rows: ExceptionView[];
  canEdit: boolean;
  numberFormat: FormatMoneyOptions["numberFormat"];
}) {
  const t = await getTranslations("documents");
  const tInbox = await getTranslations("inbox");
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center text-on-surface/60">
        <Inbox className="size-10" aria-hidden />
        <p>{tInbox("empty")}</p>
      </div>
    );
  }

  return (
    <ul data-testid="inbox-list" className="flex flex-col gap-3">
      {rows.map((row) => {
        const key = groupKey(row);
        const href = hrefFor(row);
        const title =
          row.number ?? row.fileName ?? row.counterparty ?? row.date ?? "-";
        const flag = row.flagDetail;
        return (
          <li
            key={`${row.kind}:${row.flagId ?? row.inboundDocumentId}`}
            className="flex flex-col gap-3 rounded-xl border border-on-surface/10 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <span
                className={cn(
                  "mb-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium",
                  CHIP_CLASS[row.kind === "open_flag" ? "flag" : "record"],
                )}
              >
                {t(`todo.kind.${key}`)}
              </span>
              <div>
                {href ? (
                  <Link
                    href={href}
                    title={title}
                    className="font-medium [overflow-wrap:anywhere] hover:underline"
                  >
                    {title}
                  </Link>
                ) : (
                  <span
                    title={title}
                    className="font-medium [overflow-wrap:anywhere]"
                  >
                    {title}
                  </span>
                )}
              </div>
              <p className="text-sm text-on-surface/60 [overflow-wrap:anywhere]">
                {[
                  row.date,
                  row.counterparty,
                  row.amount
                    ? formatAmount(row.amount, row.currency, numberFormat)
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {row.kind === "unprocessed_source_record" &&
              row.readState &&
              row.readState !== "reading" ? (
                <p className="text-sm">
                  {t(`readState.${row.readState}`)}
                  {row.readState === "waiting_ai" ? (
                    <>
                      {" "}
                      <Link
                        href="/settings/integrations/ai"
                        className="underline"
                      >
                        {t("readState.aiSettings")}
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : null}
              {key === "amount_mismatch" && flag ? (
                <p className="text-sm">
                  {[
                    flag.canonicalAmount
                      ? t("todo.yourAmount", {
                          amount: formatAmount(
                            flag.canonicalAmount,
                            row.currency,
                            numberFormat,
                          ),
                        })
                      : null,
                    flag.documentAmount
                      ? t("todo.sourceAmount", {
                          amount: formatAmount(
                            flag.documentAmount,
                            row.currency,
                            numberFormat,
                          ),
                        })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ) : null}
            </div>
            {canEdit ? (
              <ExceptionActions
                kind={row.kind}
                flagId={row.flagId}
                flagKind={row.flagKind}
                expenseId={row.expenseId}
                inboundDocumentId={row.inboundDocumentId}
                draftBlockedBy={row.draftBlockedBy}
                readState={row.readState}
                recordSource={row.recordSource}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
