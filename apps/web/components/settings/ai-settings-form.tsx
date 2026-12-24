"use client";

import { useState, useTransition, useCallback, useRef } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  capabilityReason,
  forbiddenMessage,
} from "@/components/forms/capability-error";
import { CheckCircle2, HelpCircle, Lock, XCircle } from "lucide-react";
import {
  updateAiSettings,
  testAiConnection,
  deleteApiKey,
  checkModelCapabilities,
} from "@/lib/actions/ai-settings";
import { Button } from "@/components/ui/button";
import { FormCheckbox } from "@/components/ui/form-checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AiProviderFields } from "@/components/settings/ai-provider-fields";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import type { AiPreset, CapabilityFlag, ModelCapabilities } from "@/lib/ai";

interface AiSettingsFormProps {
  initialData: {
    enabled: boolean;
    chatModel: string | null;
    extractionModel: string | null;
    apiKeyLast4: string | null;
    hasApiKey: boolean;
    receiptExtractionEnabled: boolean;
    apiKeyOverriddenByEnv: boolean;
    chatModelOverriddenByEnv: boolean;
    extractionModelOverriddenByEnv: boolean;
    baseUrl: string | null;
    baseUrlOverriddenByEnv: boolean;
  };
  initialCapabilities?: {
    chat: ModelCapabilities | null;
    extraction: ModelCapabilities | null;
  };
  presets: readonly AiPreset[];
  initialPresetId: string;
  /** Endpoint the deployment uses when it controls the base URL, else null. */
  deploymentBaseUrl: string | null;
  /** The saved base URL would be refused on this server now. */
  baseUrlRejected: boolean;
}

/** URL a preset fills in; the custom preset has none. */
function presetUrl(presets: readonly AiPreset[], id: string): string {
  return presets.find((p) => p.id === id)?.baseUrl ?? "";
}

/** OpenRouter is the default and is stored as "no base URL". */
function requestedUrl(presetId: string, baseUrl: string): string | null {
  return presetId === "openrouter" ? null : baseUrl.trim() || null;
}

/** `settingsAi` key for a failed connection test. */
function testErrorKey(error: CapabilityErrorDto): string {
  return `testError.${capabilityReason(error) ?? "failed"}`;
}

type TestOutcome = { ok: true } | { ok: false; code: string } | null;
type Translate = ReturnType<typeof useTranslations<"settingsAi">>;

/** The test answer for both models, one line each; codes are a fixed set. */
function testSummary(
  data: { chat: TestOutcome; extraction: TestOutcome },
  t: Translate,
) {
  const line = (outcome: TestOutcome, kind: "Chat" | "Extraction") => {
    if (!outcome) return null;
    if (outcome.ok) {
      return { text: t(kind === "Chat" ? "testChatOk" : "testExtractionOk") };
    }
    const key = `testError.${outcome.code}`;
    const reason = t(t.has(key) ? key : "testError.failed");
    const text = t(
      kind === "Chat" ? "testChatFailed" : "testExtractionFailed",
      {
        reason,
      },
    );
    return { text, failed: true };
  };
  const lines = [line(data.chat, "Chat"), line(data.extraction, "Extraction")];
  const shown = lines.filter((l) => l !== null);
  return {
    text: shown.map((l) => l.text).join("\n"),
    isError: shown.some((l) => "failed" in l),
  };
}

/** Only message keys from the server are shown; anything else is "invalid". */
function baseUrlErrorKey(code: string | undefined): string | null {
  if (!code) return null;
  return code.startsWith("baseUrlError") ? code : "baseUrlErrorInvalid";
}

const FLAG_STYLE: Record<CapabilityFlag, string> = {
  yes: "bg-primary-container/15 text-primary",
  no: "bg-on-surface/5 text-on-surface/50",
  unknown: "bg-on-surface/5 text-on-surface/60",
};
const FLAG_ICON = { yes: CheckCircle2, no: XCircle, unknown: HelpCircle };
const FLAG_TEXT = {
  yes: "capYes",
  no: "capNo",
  unknown: "capUnknown",
} as const;

function CapabilityBadge({
  label,
  flag,
}: {
  label: string;
  flag: CapabilityFlag;
}) {
  const t = useTranslations("settingsAi");
  const Icon = FLAG_ICON[flag];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${FLAG_STYLE[flag]}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}: {t(FLAG_TEXT[flag])}
    </span>
  );
}

/** Tool support of the chat model; a warning, never a block. */
function ChatToolsNote({ flag }: { flag: CapabilityFlag }) {
  const t = useTranslations("settingsAi");
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <CapabilityBadge label={t("capTools")} flag={flag} />
      </div>
      {flag !== "yes" && (
        <p className="text-xs text-on-surface/60">
          {t(flag === "no" ? "capChatNoTools" : "capChatUnknown")}
        </p>
      )}
    </>
  );
}

/** What the extraction model takes: pictures and files. */
function ReceiptCapabilities({
  loading,
  caps,
}: {
  loading: boolean;
  caps: ModelCapabilities | null | undefined;
}) {
  const t = useTranslations("settingsAi");
  if (loading) {
    return (
      <span className="text-xs text-on-surface/40">
        {t("checkingCapabilities")}
      </span>
    );
  }
  if (!caps) return null;
  return (
    <>
      <CapabilityBadge label={t("capImage")} flag={caps.image} />
      <CapabilityBadge label={t("capFile")} flag={caps.file} />
    </>
  );
}

function DeploymentPill({
  labelKey,
  helpKey,
}: {
  labelKey: "setByDeployment" | "apiKeySetByDeployment";
  helpKey: "setByDeploymentHelp";
}) {
  const t = useTranslations("settingsAi");
  return (
    <div className="space-y-2">
      <div className="inline-flex items-center gap-2 rounded-full bg-primary/10 px-3 py-1 text-sm text-primary">
        <Lock className="h-4 w-4" />
        {t(labelKey)}
      </div>
      <p className="text-xs text-on-surface/50">{t(helpKey)}</p>
    </div>
  );
}

export function AiSettingsForm({
  initialData,
  initialCapabilities,
  presets,
  initialPresetId,
  deploymentBaseUrl,
  baseUrlRejected,
}: AiSettingsFormProps) {
  const t = useTranslations("settingsAi");
  const tCommon = useTranslations("common");
  const [isPending, startTransition] = useTransition();
  const [status, setStatus] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  // Controlled: React resets uncontrolled fields after a form action, so a
  // refused save would empty them and the next save would store nothing.
  const [chatModel, setChatModel] = useState(initialData.chatModel ?? "");
  const [extractionModel, setExtractionModel] = useState(
    initialData.extractionModel ?? "",
  );
  const [apiKey, setApiKey] = useState("");
  const [chatCaps, setChatCaps] = useState(initialCapabilities?.chat);
  const [capabilities, setCapabilities] = useState(
    initialCapabilities?.extraction,
  );
  const [isLoadingCaps, setIsLoadingCaps] = useState(false);
  // Bumped when the provider changes: an answer for the old one is dropped.
  const capsRun = useRef(0);
  const [enabled, setEnabled] = useState<boolean>(initialData.enabled);
  const [receiptExtractionEnabled, setReceiptExtractionEnabled] =
    useState<boolean>(initialData.receiptExtractionEnabled);

  const [presetId, setPresetId] = useState<string>(initialPresetId);
  const [baseUrl, setBaseUrl] = useState<string>(
    initialData.baseUrl ?? presetUrl(presets, initialPresetId),
  );
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [showRejectedNotice, setShowRejectedNotice] =
    useState<boolean>(baseUrlRejected);
  const preset = presets.find((p) => p.id === presetId) ?? presets[0];

  // OpenRouter is the default and is stored as "no base URL".
  const requestedBaseUrl = requestedUrl(presetId, baseUrl);
  const capabilityBaseUrl = initialData.baseUrlOverriddenByEnv
    ? deploymentBaseUrl
    : requestedBaseUrl;

  const fetchCapabilities = useCallback(
    (model: string, apply: (caps: ModelCapabilities) => void) => {
      if (!model.trim()) return;
      setIsLoadingCaps(true);
      const run = capsRun.current;
      checkModelCapabilities(model.trim(), capabilityBaseUrl).then((result) => {
        if (run !== capsRun.current) return;
        // A refused role keeps the previous capabilities; the save refuses too.
        if (result.ok) apply(result.data);
        setIsLoadingCaps(false);
      });
    },
    [capabilityBaseUrl],
  );

  // What a model takes depends on the provider that lists it.
  function forgetCapabilities() {
    capsRun.current += 1;
    setChatCaps(undefined);
    setCapabilities(undefined);
    setIsLoadingCaps(false);
  }

  function handlePresetChange(id: string) {
    setPresetId(id);
    setBaseUrl(presetUrl(presets, id));
    setBaseUrlError(null);
    forgetCapabilities();
  }

  function handleBaseUrlChange(value: string) {
    setBaseUrl(value);
    forgetCapabilities();
  }

  function handleSubmit(formData: FormData) {
    const submittedKey = apiKey;
    startTransition(async () => {
      const result = await updateAiSettings({
        enabled: formData.get("enabled") === "on",
        chatModel: chatModel || null,
        extractionModel: extractionModel || null,
        apiKey: submittedKey,
        receiptExtractionEnabled:
          formData.get("receiptExtractionEnabled") === "on",
        // Left out when the deployment fixes the endpoint.
        ...(initialData.baseUrlOverriddenByEnv
          ? {}
          : { baseUrl: requestedBaseUrl }),
      });

      setBaseUrlError(null);
      if (result.ok) {
        setShowRejectedNotice(false);
        setApiKey("");
        setStatus({
          text: result.data.keyCleared ? t("keyClearedNotice") : t("saved"),
          isError: false,
        });
      } else if (result.error.code === "forbidden") {
        toast.error(forbiddenMessage(result.error, tCommon));
      } else {
        const { issues } = result.error;
        setBaseUrlError(
          baseUrlErrorKey(issues?.find((i) => i.path === "baseUrl")?.message),
        );
        const reason = capabilityReason(result.error);
        setStatus({
          text:
            reason === "encryption_key"
              ? t("encryptionKeyMissing")
              : t("saveFailed"),
          isError: true,
        });
      }
    });
  }

  function handleTest() {
    setStatus({ text: t("testing"), isError: false });
    setBaseUrlError(null);
    startTransition(async () => {
      // What the form shows is tested as typed; nothing is saved by it.
      const result = await testAiConnection({
        apiKey: apiKey || undefined,
        ...(initialData.baseUrlOverriddenByEnv
          ? {}
          : { baseUrl: requestedBaseUrl }),
        chatModel: chatModel || null,
        extractionModel: extractionModel || null,
      });
      if (!result.ok && result.error.code === "forbidden") {
        toast.error(forbiddenMessage(result.error, tCommon));
        return;
      }
      if (!result.ok) {
        // A refused address is shown under the field, as when saving.
        setBaseUrlError(
          baseUrlErrorKey(
            result.error.issues?.find((i) => i.path === "baseUrl")?.message,
          ),
        );
        setStatus({ text: t(testErrorKey(result.error)), isError: true });
        return;
      }
      setStatus(testSummary(result.data, t));
    });
  }

  function handleDelete() {
    startTransition(async () => {
      const result = await deleteApiKey();
      if (!result.ok) {
        if (result.error.code === "forbidden") {
          toast.error(tCommon("noPermission"));
        } else setStatus({ text: t("saveFailed"), isError: true });
        return;
      }
      setStatus({ text: t("deleted"), isError: false });
    });
  }

  return (
    <form
      action={handleSubmit}
      className="space-y-6 rounded-2xl border border-on-surface/10 bg-surface-container-low p-6"
    >
      <div className="space-y-2">
        <Label
          htmlFor="enabled"
          className="text-sm font-medium text-on-surface"
        >
          {t("enabled")}
        </Label>
        <label
          htmlFor="enabled"
          className="flex items-center gap-3 rounded-xl bg-surface-container-high px-4 py-3 text-sm text-on-surface"
        >
          <FormCheckbox
            id="enabled"
            name="enabled"
            checked={enabled}
            onCheckedChange={setEnabled}
          />
          {t("enabledHelp")}
        </label>
      </div>

      {showRejectedNotice && (
        <div
          role="alert"
          className="rounded-xl bg-error/10 px-4 py-3 text-sm text-error"
        >
          {t("baseUrlRejectedNotice")}
        </div>
      )}

      <AiProviderFields
        presets={presets}
        presetId={presetId}
        baseUrl={baseUrl}
        overriddenByEnv={initialData.baseUrlOverriddenByEnv}
        errorKey={baseUrlError}
        onPresetChange={handlePresetChange}
        onBaseUrlChange={handleBaseUrlChange}
      />

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-on-surface">
          {t("chatSection")}
        </h3>
        {initialData.chatModelOverriddenByEnv ? (
          <DeploymentPill
            labelKey="setByDeployment"
            helpKey="setByDeploymentHelp"
          />
        ) : (
          <div className="space-y-2">
            <Label
              htmlFor="chatModel"
              className="text-sm font-medium text-on-surface"
            >
              {t("chatModelLabel")}
            </Label>
            <Input
              id="chatModel"
              name="chatModel"
              value={chatModel}
              onChange={(e) => setChatModel(e.target.value)}
              placeholder="openai/gpt-4o-mini"
              onBlur={(e) => fetchCapabilities(e.target.value, setChatCaps)}
            />
            <p className="text-xs text-on-surface/50">
              {t(preset.modelHintKey)}
            </p>
            {chatCaps && <ChatToolsNote flag={chatCaps.tools} />}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-on-surface">
          {t("extractionSection")}
        </h3>
        {initialData.extractionModelOverriddenByEnv ? (
          <DeploymentPill
            labelKey="setByDeployment"
            helpKey="setByDeploymentHelp"
          />
        ) : (
          <div className="space-y-2">
            <Label
              htmlFor="extractionModel"
              className="text-sm font-medium text-on-surface"
            >
              {t("extractionModelLabel")}
            </Label>
            <Input
              id="extractionModel"
              name="extractionModel"
              value={extractionModel}
              onChange={(e) => setExtractionModel(e.target.value)}
              placeholder="openai/gpt-4o"
              onBlur={(e) => fetchCapabilities(e.target.value, setCapabilities)}
            />
            <p className="text-xs text-on-surface/50">
              {t(preset.modelHintKey)}
            </p>
            <div className="flex min-h-[24px] flex-wrap items-center gap-2">
              <ReceiptCapabilities
                loading={isLoadingCaps}
                caps={capabilities}
              />
            </div>
          </div>
        )}
      </section>

      {initialData.apiKeyOverriddenByEnv ? (
        <DeploymentPill
          labelKey="apiKeySetByDeployment"
          helpKey="setByDeploymentHelp"
        />
      ) : (
        <div className="space-y-2">
          <Label
            htmlFor="apiKey"
            className="text-sm font-medium text-on-surface"
          >
            {t("apiKey")}
          </Label>
          <Input
            id="apiKey"
            name="apiKey"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              initialData.hasApiKey
                ? t("apiKeyStored", {
                    last4: initialData.apiKeyLast4 ?? "----",
                  })
                : t("apiKeyPlaceholder")
            }
          />
        </div>
      )}

      <div className="space-y-2">
        <Label
          htmlFor="receiptExtractionEnabled"
          className="text-sm font-medium text-on-surface"
        >
          {t("receiptExtraction")}
        </Label>
        <label
          htmlFor="receiptExtractionEnabled"
          className="flex items-center gap-3 rounded-xl bg-surface-container-high px-4 py-3 text-sm text-on-surface"
        >
          <FormCheckbox
            id="receiptExtractionEnabled"
            name="receiptExtractionEnabled"
            checked={receiptExtractionEnabled}
            onCheckedChange={setReceiptExtractionEnabled}
          />
          {t("receiptExtractionHelp")}
        </label>
      </div>

      {/* Always mounted: a live region is only announced if it already exists. */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {status && (
          <div
            className={`rounded-xl px-4 py-3 text-sm break-words whitespace-pre-line ${
              status.isError
                ? "bg-error/10 text-error"
                : "bg-primary/10 text-primary"
            }`}
          >
            {status.text}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={isPending}>
          {t("save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={handleTest}
        >
          {t("test")}
        </Button>
        {initialData.hasApiKey && !initialData.apiKeyOverriddenByEnv && (
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={handleDelete}
          >
            {t("delete")}
          </Button>
        )}
      </div>
    </form>
  );
}
