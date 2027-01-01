"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/** A labelled text box over the full width. */
export function LongText({
  id,
  label,
  placeholder,
  value,
  onChange,
}: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-label text-on-surface/60 mb-1"
      >
        {label}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        maxLength={50000}
        className="w-full rounded-lg bg-surface-container-low border border-on-surface/10 px-3 py-2 text-sm text-on-surface"
        placeholder={placeholder}
      />
    </div>
  );
}

/** The save buttons of the sale form: save as draft and, unless `draftOnly`, save and publish. */
export function SaveButtons({
  pending,
  onSave,
  draftOnly,
}: {
  pending: boolean;
  onSave: (publish: boolean) => void;
  draftOnly?: boolean;
}) {
  const t = useTranslations("invoices");
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:gap-3 sm:justify-end">
      <Button
        variant={draftOnly ? "default" : "outline"}
        onClick={() => onSave(false)}
        disabled={pending}
        className="w-full sm:w-auto"
      >
        {pending ? t("saving") : t("saveAsDraft")}
      </Button>
      {!draftOnly && (
        <Button
          onClick={() => onSave(true)}
          disabled={pending}
          className="w-full sm:w-auto"
        >
          {pending ? t("saving") : t("saveAndPublish")}
        </Button>
      )}
    </div>
  );
}
