import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { monthRange, type MonthChecklist } from "@/lib/accountant-package";
import { cardHref } from "../documents/card-href";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const DOCUMENT_HREF = {
  invoice: "/invoices",
  "credit-note": "/credit-notes",
  expense: "/expenses",
  "source-record": "/inbox",
} as const;

const DOCUMENT_TYPE_KEY = {
  invoice: "invoice",
  "credit-note": "creditNote",
  expense: "expense",
  "source-record": "sourceRecord",
} as const;

const SHOWN_EXCEPTION_KINDS = [
  "expense_missing_category",
  "expense_missing_vat",
  "unprocessed_source_record",
  "open_flag",
] as const;

/** A month can have hundreds of open items; the rest is on the Expenses and Inbox pages. */
const MAX_REVIEW_ROWS = 20;

function exceptionHref(row: MonthChecklist["exceptions"][number]) {
  // A credit note's row has no link here.
  return row.documentKind === "credit_note" ? null : cardHref(row);
}

/** A source record has no page of its own: send the user to the Inbox. */
function documentHref(row: MonthChecklist["missing"][number]) {
  const base = DOCUMENT_HREF[row.documentType];
  return row.documentType === "source-record"
    ? base
    : `${base}/${row.documentId}`;
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-surface-container p-4">
      <p className="text-sm text-on-surface-variant">{label}</p>
      <p className="font-headline text-2xl font-semibold text-on-surface">
        {value}
      </p>
    </div>
  );
}

export async function ChecklistSection({
  checklist,
}: {
  checklist: MonthChecklist;
}) {
  const t = await getTranslations("accountant");
  const { counts, missing, unmatched, exceptions } = checklist;
  const total = counts.issued + counts.received + counts.unmatched;
  const reviewRows = exceptions.filter((e) =>
    (SHOWN_EXCEPTION_KINDS as readonly string[]).includes(e.kind),
  );
  const shownRows = reviewRows.slice(0, MAX_REVIEW_ROWS);
  const hiddenRows = reviewRows.slice(MAX_REVIEW_ROWS);
  // Expense checks are fixed on the Expenses list, the rest in the Inbox.
  // An expense with two issues counts once.
  const hiddenExpenseRows = hiddenRows.filter((r) =>
    r.kind.startsWith("expense_"),
  );
  const hiddenExpenses = new Set(hiddenExpenseRows.map((r) => r.documentId))
    .size;
  const hiddenInbox = hiddenRows.length - hiddenExpenseRows.length;
  const shownUnmatched = unmatched.slice(0, MAX_REVIEW_ROWS);
  const hiddenUnmatched = unmatched.length - shownUnmatched.length;
  const { from, to } = monthRange(checklist.period);
  const period = `from=${from}&to=${to}`;
  const inboxHref = `/inbox?${period}`;
  // The Expenses list does not filter by period, so the link carries none.
  const expensesHref = "/expenses?needs=any";

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("checklist.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Count label={t("checklist.issued")} value={counts.issued} />
          <Count label={t("checklist.received")} value={counts.received} />
          <Count label={t("checklist.missing")} value={counts.missing} />
          <Count label={t("checklist.unmatched")} value={counts.unmatched} />
        </div>

        {counts.unavailable > 0 && (
          <p
            className="text-sm text-on-surface-variant"
            data-testid="accountant-unavailable"
          >
            {t("checklist.unavailable", { count: counts.unavailable })}
          </p>
        )}

        <p className="text-sm text-on-surface-variant">
          {t("checklist.leftOut")}
        </p>

        {total === 0 && (
          <p className="text-sm text-on-surface-variant">
            {t("checklist.empty")}
          </p>
        )}
        {total > 0 &&
          missing.length === 0 &&
          unmatched.length === 0 &&
          counts.unavailable === 0 && (
            <p className="text-sm text-on-surface-variant">
              {t("checklist.allGood")}
            </p>
          )}

        {unmatched.length > 0 && (
          <section data-testid="accountant-unmatched">
            <h2 className="mb-2 font-headline text-sm font-semibold text-on-surface">
              {t("checklist.unmatchedTitle")}
            </h2>
            <ul className="flex flex-col gap-1">
              {shownUnmatched.map((row) => (
                <li
                  key={row.documentId}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-container px-3 py-2 text-sm text-on-surface"
                >
                  <span>{row.date}</span>
                  <span>
                    {[row.counterparty, row.number].filter(Boolean).join(" ") ||
                      t("checklist.unnamed")}
                  </span>
                  <Link
                    href={documentHref(row)}
                    className="ml-auto text-primary hover:underline"
                  >
                    {t("checklist.view")}
                  </Link>
                </li>
              ))}
            </ul>
            {hiddenUnmatched > 0 && (
              <Link
                href={inboxHref}
                className="mt-2 inline-block text-sm text-primary hover:underline"
                data-testid="accountant-unmatched-more"
              >
                {t("checklist.andMore", { count: hiddenUnmatched })}
              </Link>
            )}
          </section>
        )}

        {missing.length > 0 && (
          <section data-testid="accountant-missing">
            <h2 className="mb-2 font-headline text-sm font-semibold text-on-surface">
              {t("checklist.missingTitle")}
            </h2>
            <ul className="flex flex-col gap-1">
              {missing.map((row) => (
                <li
                  key={`${row.documentType}-${row.documentId}`}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-container px-3 py-2 text-sm text-on-surface"
                >
                  <span className="text-on-surface-variant">
                    {t(`section.${row.section}`)}
                  </span>
                  <span>
                    {t(`documentType.${DOCUMENT_TYPE_KEY[row.documentType]}`)}
                  </span>
                  <span>{row.date}</span>
                  <span>{row.counterparty ?? t("missingFile.none")}</span>
                  <span>{row.number ?? t("missingFile.none")}</span>
                  <Link
                    href={documentHref(row)}
                    className="ml-auto text-primary hover:underline"
                  >
                    {t("checklist.view")}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {shownRows.length > 0 && (
          <section data-testid="accountant-exceptions">
            <h2 className="mb-2 font-headline text-sm font-semibold text-on-surface">
              {t("checklist.exceptionsTitle")}
            </h2>
            <ul className="flex flex-col gap-1">
              {shownRows.map((row, i) => {
                const href = exceptionHref(row);
                return (
                  <li
                    key={`${row.kind}-${row.documentId ?? row.inboxItemId ?? row.flagId}-${i}`}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-container px-3 py-2 text-sm text-on-surface"
                  >
                    <span>{t(`exception.${row.kind}`)}</span>
                    {row.date && (
                      <span className="text-on-surface-variant">
                        {row.date}
                      </span>
                    )}
                    {href && (
                      <Link
                        href={href}
                        className="ml-auto text-primary hover:underline"
                      >
                        {t("checklist.view")}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
            {hiddenExpenses > 0 && (
              <Link
                href={expensesHref}
                className="mt-2 mr-4 inline-block text-sm text-primary hover:underline"
                data-testid="accountant-exceptions-more"
              >
                {t("checklist.andMore", { count: hiddenExpenses })}
              </Link>
            )}
            {hiddenInbox > 0 && (
              <Link
                href={inboxHref}
                className="mt-2 inline-block text-sm text-primary hover:underline"
                data-testid="accountant-inbox-more"
              >
                {t("checklist.andMore", { count: hiddenInbox })}
              </Link>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
