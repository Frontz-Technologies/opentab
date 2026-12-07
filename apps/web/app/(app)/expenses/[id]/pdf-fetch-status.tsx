"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { retryPdfFetchAction } from "./pdf-fetch-actions";

interface PdfFetchStatusProps {
  documentId: string;
  state: string;
  canRetry: boolean;
}

/** What happened to the PDF from the provider link. Fetched and skipped show nothing. */
export function PdfFetchStatus({
  documentId,
  state,
  canRetry,
}: PdfFetchStatusProps) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState(false);

  const text =
    state === "pending"
      ? t("pdfFetchPending")
      : state === "unavailable"
        ? t("pdfFetchUnavailable")
        : state === "blocked"
          ? t("pdfFetchBlocked")
          : state === "failed"
            ? t("pdfFetchFailed")
            : null;
  if (!text) return null;

  function retry() {
    setError(false);
    startTransition(async () => {
      const result = await retryPdfFetchAction({ documentId });
      if (result.success) router.refresh();
      else setError(true);
    });
  }

  return (
    <div className="bg-surface-container rounded-xl p-4 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <FileText className="h-5 w-5 text-on-surface/60" />
        <p className="text-sm text-on-surface/80" role="status">
          {text}
        </p>
      </div>
      {state === "failed" && canRetry && (
        <div className="flex items-center gap-2">
          {error && (
            <span className="text-xs text-error" role="alert">
              {t("pdfFetchRetryError")}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={isPending}
          >
            {t("pdfFetchRetry")}
          </Button>
        </div>
      )}
    </div>
  );
}
