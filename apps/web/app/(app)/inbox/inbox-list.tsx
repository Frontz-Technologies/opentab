import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { FormatMoneyOptions } from "@/lib/currency";
import { formatAmount, sourceChangeProp } from "../documents/format-amount";
import type { CardFormat } from "../documents/difference-line";
import { cardLines, voidsProp } from "../documents/todo-list";
import { formatDay } from "../documents/format-day";
import { cardHref, purchaseOf } from "../documents/card-href";
import { Inbox } from "lucide-react";
import { groupKey, type ExceptionView } from "@/lib/inbox";
import { cn } from "@/lib/utils";
import type { SupplierOption } from "../documents/supplier-options";
import { ExceptionActions } from "../documents/exception-actions";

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
  suppliers = [],
}: {
  suppliers?: SupplierOption[];
  rows: ExceptionView[];
  canEdit: boolean;
  numberFormat: FormatMoneyOptions["numberFormat"];
}) {
  const t = await getTranslations("documents");
  const tInbox = await getTranslations("inbox");
  const format = await getFormatter();
  const fmt: CardFormat = {
    numberFormat,
    day: (iso) => formatDay(iso, format),
  };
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
        const href = cardHref(row.target);
        const title =
          row.number ??
          row.fileName ??
          row.counterparty ??
          fmt.day(row.date) ??
          "-";
        const flag = row.flagDetail;
        const bill = purchaseOf(row.target);
        return (
          <li
            key={`${row.kind}:${row.flagId ?? row.inboxItemId}`}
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
                  fmt.day(row.date),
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
              {cardLines(t, row, flag, fmt, key).map((line, i) => (
                <p
                  key={`${i}:${line}`}
                  className="text-sm [overflow-wrap:anywhere]"
                >
                  {line}
                </p>
              ))}
            </div>
            {canEdit ? (
              <ExceptionActions
                useSource={sourceChangeProp(
                  row.sourceChange,
                  row.currency,
                  numberFormat,
                )}
                kind={row.kind}
                flagId={row.flagId}
                buttons={row.buttons}
                documentId={bill?.documentId ?? null}
                documentKind={bill?.documentKind}
                inboxItemId={row.inboxItemId}
                draftBlockedBy={row.draftBlockedBy}
                readState={row.readState}
                undo={row.undo}
                voids={voidsProp(t, row, fmt)}
                suppliers={suppliers}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
