import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { monthRange, type MonthChecklist } from "@/lib/accountant-package";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const DOCUMENT_HREF = {
  invoice: "/invoices",
  "credit-note": "/credit-notes",
  expense: "/expenses",
} as const;

const DOCUMENT_TYPE_KEY = {
  invoice: "invoice",
  "credit-note": "creditNote",
  expense: "expense",
} as const;

const SHOWN_EXCEPTION_KINDS = [
  "expense_missing_category",
  "expense_missing_vat",
  "unprocessed_source_record",
  "open_flag",
] as const;

/** A month can have hundreds of open items; the rest is on the documents page. */
const MAX_REVIEW_ROWS = 20;

function exceptionHref(row: MonthChecklist["exceptions"][number]) {
  if (row.expenseId) return `/expenses/${row.expenseId}`;
  if (row.invoiceId) return `/invoices/${row.invoiceId}`;
  return null;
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
  const { counts, missing, exceptions } = checklist;
  const total = counts.issued + counts.received;
  const reviewRows = exceptions.filter((e) =>
    (SHOWN_EXCEPTION_KINDS as readonly string[]).includes(e.kind),
  );
  const shownRows = reviewRows.slice(0, MAX_REVIEW_ROWS);
  const hiddenCount = reviewRows.length - shownRows.length;
  const { from, to } = monthRange(checklist.period);

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("checklist.title")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid gap-3 sm:grid-cols-3">
          <Count label={t("checklist.issued")} value={counts.issued} />
          <Count label={t("checklist.received")} value={counts.received} />
          <Count label={t("checklist.missing")} value={counts.missing} />
        </div>

        <p className="text-sm text-on-surface-variant">
          {t("checklist.leftOut")}
        </p>

        {total === 0 && (
          <p className="text-sm text-on-surface-variant">
            {t("checklist.empty")}
          </p>
        )}
        {total > 0 && missing.length === 0 && (
          <p className="text-sm text-on-surface-variant">
            {t("checklist.allGood")}
          </p>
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
                    href={`${DOCUMENT_HREF[row.documentType]}/${row.documentId}`}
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
                    key={`${row.kind}-${row.expenseId ?? row.invoiceId ?? row.inboundDocumentId ?? row.flagId}-${i}`}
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
            {hiddenCount > 0 && (
              <Link
                href={`/documents?tab=todo&from=${from}&to=${to}`}
                className="mt-2 inline-block text-sm text-primary hover:underline"
                data-testid="accountant-exceptions-more"
              >
                {t("checklist.andMore", { count: hiddenCount })}
              </Link>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
