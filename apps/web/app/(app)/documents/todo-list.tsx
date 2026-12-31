import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import type { FormatMoneyOptions } from "@/lib/currency";
import { formatAmount, sourceChangeProp } from "./format-amount";
import type { ExceptionGroup, ExceptionView, FlagDetail } from "@/lib/inbox";
import type { Difference } from "@/lib/inbox/reconcile-types";
import type { CategoryOption } from "./category-picker";
import { ExceptionActions } from "./exception-actions";
import { cardHref } from "./card-href";
import type { SupplierOption } from "./supplier-options";
import { formatDay } from "./format-day";

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** What a card line needs to write numbers and days for the reader. */
export type CardFormat = {
  numberFormat: FormatMoneyOptions["numberFormat"];
  /** A stored ISO day in the reader's locale; null stays null. */
  day: (iso: string | null) => string | null;
};

/** The most candidates a `several` card lists; the rest are counted. */
const SHOWN_CANDIDATES = 5;

/** The groups whose cards print the mismatch line; one rule for both lists. */
export function showsMismatchLine(groupKey: string): boolean {
  return (
    groupKey === "amount_mismatch" ||
    groupKey === "source_review" ||
    groupKey === "number_conflict"
  );
}

/** One difference of a review: yours against the source, money in its currency. `prefix` names the message keys of the line. */
export function differenceLine(
  t: Translate,
  d: Difference,
  all: Difference[],
  currency: string | null,
  fmt: CardFormat,
  prefix = "todo.diff",
): string {
  const money = ["amount", "vat", "owed", "withheld"].includes(d.field);
  // Yours is in your currency, which is named when the currency differs.
  const yourCurrency =
    all.find((x) => x.field === "currency")?.ours ?? currency;
  const value = (v: string | null, own: string | null) =>
    v === null
      ? "-"
      : money
        ? formatAmount(v, own, fmt.numberFormat)
        : d.field === "date"
          ? (fmt.day(v) ?? v)
          : v;
  return t(`${prefix}.${d.field}`, {
    yours: value(d.ours, yourCurrency),
    source: value(d.theirs, currency),
  });
}

/** "Yours / Source" amounts of a mismatch, each in its own currency; a flag with no expense says why. The reason is chosen server-side. */
export function mismatchLine(
  t: Translate,
  row: ExceptionView,
  flag: Pick<
    FlagDetail,
    | "differences"
    | "reason"
    | "canonicalAmount"
    | "documentAmount"
    | "canonicalVat"
    | "documentVat"
    | "vatDiffers"
  >,
  numberFormat: FormatMoneyOptions["numberFormat"],
): string {
  switch (row.reason) {
    case "supplier_vat_charged":
    case "base_differs":
    case "totals_differ":
    case "gross_differs":
    case "extra_charges":
    case "invalid_source":
      return t(`todo.review.${row.reason}`);
    case "amounts": {
      const show = (
        key: "yourAmount" | "sourceAmount",
        value: string | null,
        currency: string | null,
      ) =>
        value
          ? t(`todo.${key}`, {
              amount: formatAmount(value, currency, numberFormat),
            })
          : "";
      // Equal amounts say nothing: the card shows only what differs. Nor do
      // they where the owed and withheld lines of a bill already tell them.
      const same =
        flag.differences?.some((d) => d.field === "owed") ||
        (flag.canonicalAmount !== null &&
          flag.documentAmount !== null &&
          Number(flag.canonicalAmount) === Number(flag.documentAmount));
      return [
        same ? "" : show("yourAmount", flag.canonicalAmount, row.currency),
        same
          ? ""
          : show("sourceAmount", flag.documentAmount, row.documentCurrency),
        flag.vatDiffers
          ? t("todo.vatLine", {
              yours: formatAmount(
                flag.canonicalVat!,
                row.currency,
                numberFormat,
              ),
              source: formatAmount(
                flag.documentVat!,
                row.documentCurrency,
                numberFormat,
              ),
            })
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "no_expense_vat":
      return t("todo.noExpenseVat", {
        source: formatAmount(
          flag.documentVat!,
          row.documentCurrency,
          numberFormat,
        ),
      });
    case "cancelled":
      return t("todo.review.cancelled");
    case "no_amount":
      return "";
    case "no_expense_amount":
      return flag.documentAmount
        ? t("todo.noExpenseAmount", {
            amount: formatAmount(
              flag.documentAmount,
              row.documentCurrency,
              numberFormat,
            ),
          })
        : "";
  }
}

/** One line per document a `several` card lists, then how many more there are. */
function candidateLines(
  t: Translate,
  row: ExceptionView,
  fmt: CardFormat,
): string[] {
  const lines = row.candidates.slice(0, SHOWN_CANDIDATES).map((c) => {
    const label = t("todo.candidate", {
      number: c.number ?? "-",
      date: fmt.day(c.day) ?? "-",
      amount: c.amount
        ? formatAmount(c.amount, c.currency, fmt.numberFormat)
        : "-",
    });
    const differences = c.differences
      .map((d) =>
        differenceLine(t, d, c.differences, row.documentCurrency, fmt),
      )
      .join(" · ");
    return differences
      ? t("todo.candidateLine", { label, differences })
      : label;
  });
  const more =
    Math.max(0, row.candidates.length - SHOWN_CANDIDATES) + row.candidatesCut;
  return more > 0
    ? [...lines, t("todo.candidatesMore", { count: more })]
    : lines;
}

const MEANS: Record<string, string> = {
  "10": "meansCash",
  "20": "meansCheque",
  "30": "meansTransfer",
  "42": "meansTransfer",
  "58": "meansTransfer",
  "48": "meansCard",
  "54": "meansCard",
  "55": "meansCard",
  "49": "meansDebit",
  "59": "meansDebit",
};

/** Which of two typed payments "Same document" keeps and which it voids. */
export function mergedPaymentsText(
  t: Translate,
  { related }: ExceptionView,
  fmt: CardFormat,
): string | null {
  if (!related?.payments) return null;
  const { stays, goes } = related.payments;
  const said = (p: typeof stays) => ({
    amount: formatAmount(p.amount, p.currency, fmt.numberFormat),
    day: fmt.day(p.day) ?? p.day,
    method: t(`todo.${MEANS[p.meansCode ?? ""] ?? "meansNone"}`),
  });
  const kept = said(stays);
  const gone = said(goes);
  return t("todo.mergedPayments", {
    keptAmount: kept.amount,
    keptDay: kept.day,
    keptMethod: kept.method,
    ...gone,
  });
}

/** The older record a new one looks like, when the organisation still has it. */
function suggestedLines(
  t: Translate,
  row: ExceptionView,
  fmt: CardFormat,
): string[] {
  const { related } = row;
  if (!related) return [];
  const merged = mergedPaymentsText(t, row, fmt);
  const { number, counterparty, day, amount, currency, quote } = related;
  const facts = {
    day: fmt.day(day ?? null) ?? "-",
    amount: amount
      ? formatAmount(amount, currency ?? null, fmt.numberFormat)
      : "-",
  };
  const same = number
    ? t("todo.suggested", { number, ...facts })
    : counterparty
      ? t("todo.suggestedFrom", { supplier: counterparty, ...facts })
      : t("todo.suggestedUnnumbered", facts);
  return [
    ...(quote ? [t("todo.paymentQuote", { quote })] : []),
    ...(merged ? [merged] : []),
    same,
  ];
}

export function voidsProp(
  t: Translate,
  row: ExceptionView,
  fmt: CardFormat,
): { staysId: string; goesId: string; text: string } | null {
  const text = mergedPaymentsText(t, row, fmt);
  if (!text) return null;
  const { stays, goes } = row.related!.payments!;
  return { staysId: stays.id, goesId: goes.id, text };
}

/**
 * Card lines: reason, difference, amounts, then one per candidate of a
 * `several` card. Amounts and VAT stay out of the difference when the amounts
 * line shows them.
 */
export function cardLines(
  t: Translate,
  row: ExceptionView,
  flag: Parameters<typeof mismatchLine>[2] | null,
  fmt: CardFormat,
  groupKey: string,
): string[] {
  if (groupKey === "cancelled_in_source") {
    const { expenseId, invoiceId, creditNoteId } = row.target;
    const hasTarget = expenseId || invoiceId || creditNoteId;
    return [t(hasTarget ? "todo.cancelled.kept" : "todo.cancelled.noTarget")];
  }
  if (groupKey === "suggested_match") return suggestedLines(t, row, fmt);
  if (groupKey === "like_cancelled") return [t("todo.likeCancelled")];
  if (groupKey === "payment_doubted") {
    const { quote } = row.flagDetail ?? {};
    return [
      t("todo.paymentDoubted"),
      ...(quote ? [t("todo.paymentQuote", { quote })] : []),
    ];
  }
  if (!flag) {
    return row.recordRef ? [t("todo.recordMark", { mark: row.recordRef })] : [];
  }
  const amounts = showsMismatchLine(groupKey) && row.reason !== "cancelled";
  const own = amounts && row.reason === "amounts";
  const sentence = flag.reason
    ? t(`todo.decision.${flag.reason}`)
    : row.reason === "cancelled"
      ? t("todo.review.cancelled")
      : "";
  const diffs = (flag.differences ?? []).filter(
    (d) => !(own && (d.field === "amount" || d.field === "vat")),
  );
  return [
    sentence,
    diffs
      .map((d) =>
        differenceLine(t, d, flag.differences ?? [], row.documentCurrency, fmt),
      )
      .join(" · "),
    amounts ? mismatchLine(t, row, flag, fmt.numberFormat) : "",
    ...candidateLines(t, row, fmt),
  ].filter(Boolean);
}

/**
 * "To do" tab: exceptions grouped by kind, each with its actions. Groups arrive
 * capped; total is the real group size. Accountants only read, so they get no buttons.
 */
export async function TodoList({
  groups,
  canEdit,
  numberFormat,
  categories,
  suppliers,
}: {
  groups: ExceptionGroup<ExceptionView>[];
  canEdit: boolean;
  numberFormat: FormatMoneyOptions["numberFormat"];
  categories: CategoryOption[];
  suppliers: SupplierOption[];
}) {
  const t = await getTranslations("documents");
  const locale = await getLocale();
  const format = await getFormatter();
  const fmt: CardFormat = {
    numberFormat,
    day: (iso) => formatDay(iso, format),
  };
  if (groups.length === 0) {
    return (
      <p className="py-12 text-center text-on-surface/60">{t("empty.todo")}</p>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`todo-${group.key}`}>
          <h2 id={`todo-${group.key}`} className="text-base font-semibold">
            {t("todo.heading", {
              kind: t(`todo.kind.${group.key}`),
              count: group.total,
            })}
          </h2>
          <p className="mb-3 text-sm text-on-surface/60">
            {t(`todo.hint.${group.key}`)}
          </p>
          {group.total > group.rows.length ? (
            <p className="mb-3 text-sm">
              {t("todo.showing", {
                shown: group.rows.length,
                total: group.total,
              })}
            </p>
          ) : null}
          <ul className="flex flex-col gap-3">
            {group.rows.map((row) => {
              const href = cardHref(row.target);
              const title =
                row.number ??
                row.fileName ??
                row.counterparty ??
                fmt.day(row.date) ??
                "-";
              const flag = row.flagDetail;
              return (
                <li
                  key={`${row.kind}:${row.flagId ?? row.expenseId ?? row.invoiceId ?? row.inboxItemId}`}
                  className="flex flex-col gap-3 rounded-xl border border-on-surface/10 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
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
                    {cardLines(t, row, flag, fmt, group.key).map((line, i) => (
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
                      expenseId={row.target.expenseId}
                      inboxItemId={row.inboxItemId}
                      draftBlockedBy={row.draftBlockedBy}
                      readState={row.readState}
                      undo={row.undo}
                      voids={voidsProp(t, row, fmt)}
                      categories={categories}
                      suppliers={suppliers}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
