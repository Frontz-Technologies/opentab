"use client";

import { useTranslations } from "next-intl";
import {
  MappingPanel,
  type AiSuggestion,
} from "@/components/import/mapping-panel";
import { ReviewList } from "@/components/import/review-list";
import { ContactPreview } from "@/components/import/contact-preview";
import { useNumberFormat } from "@/components/providers/number-format-provider";

export interface ParsedImport {
  importId: string;
  headers: string[];
  rowCount: number;
  sample: Record<string, string>[];
}

interface ReviewStepProps {
  entityKey: string;
  salesImport: boolean;
  fields: Array<{ name: string; required: boolean }>;
  parsed: ParsedImport;
  mapping: Record<string, string | null>;
  skipped: Set<number>;
  autoCreateContact: boolean;
  pricesIncludeTax: boolean;
  aiLoading: boolean;
  aiSuggestions: AiSuggestion[];
  pending: boolean;
  savedCount: number;
  onMappingChange: (mapping: Record<string, string | null>) => void;
  onAutoCreateContactChange: (v: boolean) => void;
  onPricesIncludeTaxChange: (v: boolean) => void;
  onToggleSkip: (rowNumber: number) => void;
  onContinue: () => void;
}

export function ReviewStep({
  entityKey,
  salesImport,
  fields,
  parsed,
  mapping,
  skipped,
  autoCreateContact,
  pricesIncludeTax,
  aiLoading,
  aiSuggestions,
  pending,
  savedCount,
  onMappingChange,
  onAutoCreateContactChange,
  onPricesIncludeTaxChange,
  onToggleSkip,
  onContinue,
}: ReviewStepProps) {
  const t = useTranslations("import");
  const numberFormat = useNumberFormat();
  return (
    <>
      <div className="flex flex-col md:flex-row gap-6">
        <MappingPanel
          headers={parsed.headers}
          fields={fields}
          mapping={mapping}
          onChange={onMappingChange}
          showAutoCreateContact={
            entityKey === "invoices" || entityKey === "credit-notes"
          }
          autoCreateContact={autoCreateContact}
          onAutoCreateContactChange={onAutoCreateContactChange}
          pricesIncludeTax={
            salesImport
              ? {
                  checked: pricesIncludeTax,
                  onChange: onPricesIncludeTaxChange,
                }
              : undefined
          }
          onContinue={onContinue}
          pending={pending}
          aiLoading={aiLoading}
          aiSuggestions={aiSuggestions}
        />
        <div className="flex-1 min-w-0 space-y-2">
          {parsed.rowCount > parsed.sample.length && (
            <p className="text-xs text-on-surface-variant">
              {t("reviewSampleHint", {
                shown: parsed.sample.length,
                total: parsed.rowCount,
              })}
            </p>
          )}
          {entityKey !== "contacts" && (
            <ContactPreview
              request={{
                entityKey,
                importId: parsed.importId,
                mapping,
                skippedByUser: [...skipped],
                createContacts: autoCreateContact,
                pricesIncludeTax,
                numberFormat,
              }}
            />
          )}
          <ReviewList
            entityKey={entityKey}
            rows={parsed.sample}
            mapping={mapping}
            skipped={skipped}
            onToggleSkip={onToggleSkip}
          />
        </div>
      </div>
      {pending && (
        <div role="status" className="text-sm text-on-surface-variant">
          {savedCount > 0
            ? t("committingCount", { count: savedCount })
            : t("committing")}
        </div>
      )}
    </>
  );
}
