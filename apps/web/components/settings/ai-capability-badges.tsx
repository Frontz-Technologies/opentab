import { useTranslations } from "next-intl";
import { CheckCircle2, HelpCircle, Lock, XCircle } from "lucide-react";
import type { CapabilityFlag, ModelCapabilities } from "@/lib/ai";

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
export function ChatToolsNote({ flag }: { flag: CapabilityFlag }) {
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
export function ReceiptCapabilities({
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

export function DeploymentPill({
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
