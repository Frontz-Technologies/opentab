"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface MappingField {
  name: string;
  required: boolean;
}

export interface AiSuggestion {
  ourField: string;
  theirHeader: string;
  confidence: number;
  reason?: string;
  autoApply: boolean;
}

interface MappingPanelProps {
  headers: string[];
  fields: MappingField[];
  mapping: Record<string, string | null>;
  onChange: (mapping: Record<string, string | null>) => void;
  showAutoCreateContact: boolean;
  autoCreateContact: boolean;
  onAutoCreateContactChange: (v: boolean) => void;
  onContinue: () => void;
  pending?: boolean;
  pricesIncludeTax?: { checked: boolean; onChange: (v: boolean) => void };
  aiLoading?: boolean;
  aiSuggestions?: AiSuggestion[];
}

export function MappingPanel({
  headers,
  fields,
  mapping,
  onChange,
  showAutoCreateContact,
  autoCreateContact,
  onAutoCreateContactChange,
  onContinue,
  pending,
  pricesIncludeTax,
  aiLoading,
  aiSuggestions,
}: MappingPanelProps) {
  const t = useTranslations("import");
  const [open, setOpen] = useState(true);
  const triggerRefs = useRef<Record<string, HTMLElement | null>>({});
  const mappedCount = Object.values(mapping).filter(Boolean).length;
  const requiredFieldNames = fields
    .filter((f) => f.required)
    .map((f) => f.name);
  const mappedFieldNames = new Set(
    Object.values(mapping).filter(Boolean) as string[],
  );
  const missingRequired = requiredFieldNames.filter(
    (n) => !mappedFieldNames.has(n),
  );
  const continueDisabled = missingRequired.length > 0;

  const suggestionByHeader = new Map(
    (aiSuggestions ?? []).map((s) => [s.theirHeader, s] as const),
  );
  const autoMatchedCount = (aiSuggestions ?? []).filter(
    (s) => s.autoApply,
  ).length;

  // Sentinel for the "skip this column" option. base-ui accepts an empty string
  // but Radix, a possible swap, does not.
  const SKIP_VALUE = "__skip__";

  function setOne(header: string, value: string | null) {
    onChange({ ...mapping, [header]: value });
  }

  return (
    <div className="md:sticky md:top-4 md:self-start md:w-[440px] space-y-3">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="md:hidden flex items-center justify-between w-full bg-surface-container rounded-xl p-4 text-left">
          <span className="font-label text-on-surface">
            {t("mappedCounter", { mapped: mappedCount, total: headers.length })}
          </span>
          {open ? (
            <ChevronUp className="h-5 w-5 text-on-surface/60" />
          ) : (
            <ChevronDown className="h-5 w-5 text-on-surface/60" />
          )}
        </CollapsibleTrigger>
        <CollapsibleContent className="md:!block">
          <div className="bg-surface-container rounded-xl p-4 space-y-3">
            <div className="hidden md:flex items-baseline justify-between">
              <h2 className="font-label text-on-surface">
                {t("mappingHeading")}
              </h2>
              <span className="text-sm text-on-surface-variant">
                {t("mappedCounter", {
                  mapped: mappedCount,
                  total: headers.length,
                })}
              </span>
            </div>

            {aiLoading && (
              <div className="flex items-center gap-2 text-sm text-on-surface-variant">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("ai.lookingForMatches")}
              </div>
            )}

            {!aiLoading && autoMatchedCount > 0 && (
              <p className="text-xs text-primary">
                {t("ai.matchedSummary", { count: autoMatchedCount })}
              </p>
            )}

            {missingRequired.length > 0 && (
              <p className="text-xs text-error">
                {t("requiredMissing", { fields: missingRequired.join(", ") })}
              </p>
            )}

            <ul className="space-y-2">
              {headers.map((h) => {
                const suggestion = suggestionByHeader.get(h);
                // Default to SKIP_VALUE so the Select is controlled from the
                // first render; undefined makes base-ui uncontrolled, then it
                // warns on first interaction.
                const value = mapping[h] ?? SKIP_VALUE;
                const labelId = `map-label-${h}`;
                return (
                  <li key={h} className="flex flex-wrap items-center gap-2">
                    <span
                      id={labelId}
                      className="font-mono text-xs text-on-surface flex-[3_1_0] min-w-0 truncate"
                    >
                      {h}
                    </span>
                    <div className="flex-[2_1_0] flex items-center gap-2 min-w-0">
                      <Select
                        value={value}
                        onValueChange={(v) =>
                          setOne(h, v === SKIP_VALUE ? null : v)
                        }
                      >
                        <SelectTrigger
                          ref={(el) => {
                            triggerRefs.current[h] = el;
                          }}
                          className="h-9 w-full"
                          aria-labelledby={labelId}
                          aria-label={t("mapsTo")}
                        >
                          <SelectValue placeholder={t("skip")} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={SKIP_VALUE}>
                            {t("skip")}
                          </SelectItem>
                          {fields.map((f) => (
                            <SelectItem key={f.name} value={f.name}>
                              {f.name}
                              {f.required ? " *" : ""}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {suggestion &&
                        suggestion.autoApply &&
                        value === suggestion.ourField && (
                          <span
                            className="text-xs px-1.5 py-0.5 rounded-full bg-primary/15 text-primary"
                            title={suggestion.reason}
                          >
                            {t("ai.autoMatched")}
                          </span>
                        )}
                    </div>
                    {suggestion &&
                      !suggestion.autoApply &&
                      value !== suggestion.ourField && (
                        <button
                          type="button"
                          className="basis-full whitespace-normal text-left text-xs px-2 py-1 rounded-lg bg-warning/15 text-warning hover:bg-warning/25 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                          title={suggestion.reason}
                          onClick={() => {
                            setOne(h, suggestion.ourField);
                            // The chip unmounts: keep the keyboard on this row.
                            triggerRefs.current[h]?.focus();
                          }}
                        >
                          {t("ai.suggestsField", {
                            field: suggestion.ourField,
                          })}
                        </button>
                      )}
                  </li>
                );
              })}
            </ul>

            {showAutoCreateContact && (
              <label
                className={cn(
                  "flex items-center justify-between gap-3 pt-2 border-t border-on-surface/10",
                )}
              >
                <span className="text-sm text-on-surface">
                  {t("autoCreateContactToggle")}
                </span>
                <Switch
                  checked={autoCreateContact}
                  onCheckedChange={onAutoCreateContactChange}
                />
              </label>
            )}

            {pricesIncludeTax && (
              <label
                className={cn(
                  "flex items-center justify-between gap-3 pt-2 border-t border-on-surface/10",
                )}
              >
                <span className="text-sm text-on-surface">
                  {t("pricesIncludeTaxToggle")}
                </span>
                <Switch
                  checked={pricesIncludeTax.checked}
                  onCheckedChange={pricesIncludeTax.onChange}
                />
              </label>
            )}

            <Button
              onClick={onContinue}
              disabled={continueDisabled || pending}
              className="w-full"
            >
              {t("continueToReview")}
            </Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
