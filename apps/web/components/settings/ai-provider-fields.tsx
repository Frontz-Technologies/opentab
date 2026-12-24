"use client";

import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AiPreset } from "@/lib/ai";

interface AiProviderFieldsProps {
  presets: readonly AiPreset[];
  presetId: string;
  baseUrl: string;
  /** The deployment fixes the endpoint, so it is shown but not editable. */
  overriddenByEnv: boolean;
  /** `settingsAi` message key for a rejected base URL, if any. */
  errorKey: string | null;
  onPresetChange: (presetId: string) => void;
  onBaseUrlChange: (baseUrl: string) => void;
}

/** The address a maker's host needs, for the "wrong path" message. */
function suggestedAddress(presets: readonly AiPreset[], url: string): string {
  try {
    const host = new URL(url).hostname;
    const native = presets.find(
      (p) => p.kind !== "compatible" && new URL(p.baseUrl).hostname === host,
    );
    return native?.baseUrl ?? `https://${host}/v1`;
  } catch {
    return "";
  }
}

export function AiProviderFields({
  presets,
  presetId,
  baseUrl,
  overriddenByEnv,
  errorKey,
  onPresetChange,
  onBaseUrlChange,
}: AiProviderFieldsProps) {
  const t = useTranslations("settingsAi");

  if (overriddenByEnv) {
    return (
      <section className="space-y-3">
        <h3 className="text-sm font-medium text-on-surface">
          {t("providerSection")}
        </h3>
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-sm text-primary">
            <Lock className="h-4 w-4" />
            {t("baseUrlSetByDeployment")}
          </div>
          <p className="text-xs text-on-surface/50">
            {t("setByDeploymentHelp")}
          </p>
        </div>
      </section>
    );
  }

  const isCustom = presetId === "custom";

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium text-on-surface">
        {t("providerSection")}
      </h3>
      <div className="space-y-2">
        <Label
          htmlFor="aiPreset"
          className="text-sm font-medium text-on-surface"
        >
          {t("presetLabel")}
        </Label>
        <Select value={presetId} onValueChange={onPresetChange}>
          <SelectTrigger id="aiPreset" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {presets.map((preset) => (
              <SelectItem key={preset.id} value={preset.id}>
                {t(preset.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label
          htmlFor="baseUrl"
          className="text-sm font-medium text-on-surface"
        >
          {t("baseUrlLabel")}
        </Label>
        <Input
          id="baseUrl"
          value={baseUrl}
          disabled={!isCustom}
          placeholder={t("baseUrlPlaceholder")}
          aria-invalid={errorKey ? true : undefined}
          onChange={(e) => onBaseUrlChange(e.target.value)}
        />
        <p className="text-xs text-on-surface/50">{t("baseUrlHelp")}</p>
        {errorKey && (
          <p className="text-xs text-destructive">
            {t(errorKey, { address: suggestedAddress(presets, baseUrl) })}
          </p>
        )}
      </div>
    </section>
  );
}
