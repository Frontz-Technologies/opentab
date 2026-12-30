"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Hourglass, Info, Paperclip, Sparkles, Upload, X } from "lucide-react";
import { CARD } from "@/components/documents/sale-detail-parts";
import { Button } from "@/components/ui/button";
import type { BillReceipt } from "./use-bill-receipt";

function NoData({ onClose }: { onClose: () => void }) {
  const t = useTranslations("expenses");
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-lg bg-surface-container-high px-4 py-3"
    >
      <Info aria-hidden="true" className="h-5 w-5 text-on-surface-variant" />
      <div className="flex-1 space-y-1">
        <p className="text-sm text-on-surface font-medium">
          {t("receiptNoDataTitle")}
        </p>
        <p className="text-xs text-on-surface-variant">
          {t("receiptNoDataBody")}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        aria-label={t("dismiss")}
        onClick={onClose}
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </Button>
    </div>
  );
}

function Prompt({ receipt }: { receipt: BillReceipt }) {
  const t = useTranslations("expenses");
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg bg-primary/10 px-4 py-3">
      <Sparkles className="h-5 w-5 text-primary" />
      <span className="text-sm text-on-surface flex-1 min-w-48">
        {t("autofillPrompt")}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="button" onClick={receipt.apply}>
          {t("autofillApply")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={receipt.discard}
        >
          {t("autofillIgnore")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={receipt.applyAlways}
        >
          {t("autofillAlways")}
        </Button>
      </div>
    </div>
  );
}

/** The receipt of a new expense: the upload button, then the file and what was read. */
export function ReceiptCard({
  receipt,
  reading,
  busy,
}: {
  receipt: BillReceipt;
  /** The organisation reads receipts: the button says so while it does. */
  reading: boolean;
  busy: boolean;
}) {
  const t = useTranslations("expenses");
  const input = useRef<HTMLInputElement>(null);
  const { file, uploading } = receipt;
  if (file) {
    return (
      <div className={`${CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Paperclip className="h-[18px] w-[18px] shrink-0 text-primary" />
            <span className="truncate text-sm font-medium text-on-surface">
              {file.fileName}
            </span>
            <span className="shrink-0 text-xs text-on-surface/50">
              ({Math.round(file.fileSize / 1024)} KB)
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={receipt.remove}
          >
            <X className="h-4 w-4" />
            {t("removeAttachment")}
          </Button>
        </div>
        {receipt.noData && <NoData onClose={receipt.closeNoData} />}
        {receipt.prompt && <Prompt receipt={receipt} />}
      </div>
    );
  }
  const busyText = reading ? t("analyzingReceipt") : t("uploading");
  return (
    <div className={`${CARD} flex flex-wrap items-center gap-x-4 gap-y-2`}>
      <input
        ref={input}
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Empty the input so choosing the same file after a failed read
          // fires a change again.
          e.target.value = "";
          if (picked) receipt.upload(picked);
        }}
      />
      <Button
        variant="outline"
        type="button"
        onClick={() => input.current?.click()}
        disabled={uploading || busy}
      >
        {uploading ? (
          <Hourglass className="h-[18px] w-[18px] mr-1" />
        ) : (
          <Upload className="h-[18px] w-[18px] mr-1" />
        )}
        {uploading ? busyText : t("uploadReceipt")}
      </Button>
      <span className="text-sm text-on-surface/50">
        {uploading ? t("processingReceiptHint") : t("uploadReceiptHint")}
      </span>
    </div>
  );
}
