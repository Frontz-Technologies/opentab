"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  wordImportMessage,
  type ImportMessage,
  type ImportTranslator,
} from "@/lib/import/client";

interface DoneSummaryProps {
  result: {
    created: number;
    skipped: { row: number; message: ImportMessage }[];
    skippedByUser: number;
    failed: number;
    errorCsv: string | null;
    stoppedAtRow?: number | null;
    existingDraftRows?: number[];
  };
  entityName: string;
  onDownloadErrors: () => void;
  onDone: () => void;
}

const MAX_SHOWN_ROWS = 20;

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-surface-container-low rounded-xl p-4">
      <p className="text-xs text-on-surface/60 uppercase tracking-wide">
        {label}
      </p>
      <p className="text-3xl font-headline font-bold text-on-surface mt-1">
        {value}
      </p>
    </div>
  );
}

export function DoneSummary({
  result,
  entityName,
  onDownloadErrors,
  onDone,
}: DoneSummaryProps) {
  const t = useTranslations("import");
  // The heading takes the focus, so a keyboard or screen reader user hears it.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  const stopped = typeof result.stoppedAtRow === "number";
  const draftRows = result.existingDraftRows ?? [];
  // A draft row is named in the sentence about drafts, not in the list too.
  const listed = result.skipped.filter((s) => !draftRows.includes(s.row));
  const shownRows = draftRows.slice(0, MAX_SHOWN_ROWS).join(", ");
  const rowsText =
    draftRows.length > MAX_SHOWN_ROWS ? `${shownRows}, ...` : shownRows;
  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center text-center space-y-3">
        {stopped ? (
          <AlertTriangle className="h-12 w-12 text-warning" />
        ) : (
          <CheckCircle2 className="h-12 w-12 text-primary" />
        )}
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="font-headline text-2xl font-bold text-on-surface outline-none"
        >
          {stopped ? t("importStopped") : t("importComplete")}
        </h2>
      </div>
      {stopped && (
        <p role="alert" className="text-center text-sm text-on-surface">
          {t("errorStopped", {
            count: result.created + result.skipped.length,
          })}
        </p>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label={t("created")} value={result.created} />
        <StatCard label={t("skippedDup")} value={result.skipped.length} />
        <StatCard
          label={
            result.stoppedAtRow !== undefined
              ? t("skippedRows")
              : t("skippedByUser")
          }
          value={result.skippedByUser}
        />
        <StatCard
          label={
            result.stoppedAtRow !== undefined ? t("failedRows") : t("failed")
          }
          value={result.failed}
        />
      </div>
      {listed.length > 0 && (
        <ul className="text-center text-sm text-on-surface-variant">
          {listed.slice(0, MAX_SHOWN_ROWS).map(({ row, message }) => (
            <li key={row}>
              {t("skippedRow", {
                row,
                reason: wordImportMessage(t as ImportTranslator, message),
              })}
            </li>
          ))}
          {listed.length > MAX_SHOWN_ROWS && <li>...</li>}
        </ul>
      )}
      {draftRows.length > 0 && (
        <p className="text-center text-sm text-on-surface-variant">
          {t("existingDrafts", { rows: rowsText })}
        </p>
      )}
      <div className="flex gap-3 justify-end">
        {result.failed > 0 && result.errorCsv && (
          <Button variant="outline" onClick={onDownloadErrors}>
            {t("downloadErrorCsv", { count: result.failed })}
          </Button>
        )}
        <Button onClick={onDone}>
          {t("goToEntity", { entity: entityName })}
        </Button>
      </div>
    </div>
  );
}
