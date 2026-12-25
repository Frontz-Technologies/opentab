import { useTranslations } from "next-intl";

interface AiPrivacyNoticeProps {
  /** The deployment sets the AI key, so some features ignore the switch. */
  keyFromEnv: boolean;
  /** The endpoint is the organisation's own choice, so the EU hint applies. */
  showEuHint: boolean;
}

/** What each AI feature sends to the provider, in plain words. */
export function AiPrivacyNotice({
  keyFromEnv,
  showEuHint,
}: AiPrivacyNoticeProps) {
  const t = useTranslations("settingsAi.privacy");
  const sections = [
    { title: t("chatTitle"), body: t("chat") },
    { title: t("receiptsTitle"), body: t("receipts") },
    { title: t("mailTitle"), body: t("mail") },
    { title: t("csvTitle"), body: t("csv") },
    {
      title: t("offTitle"),
      body: keyFromEnv ? t("offEnvKey") : t("offNoKey"),
    },
    { title: t("retentionTitle"), body: t("retention") },
    ...(showEuHint ? [{ title: t("euTitle"), body: t("eu") }] : []),
  ];

  return (
    <section
      aria-labelledby="ai-privacy"
      className="mt-8 space-y-4 rounded-2xl bg-surface-container-low p-6"
    >
      <h2 id="ai-privacy" className="text-base font-semibold">
        {t("title")}
      </h2>
      {sections.map((s) => (
        <div key={s.title} className="space-y-1">
          <h3 className="text-sm font-medium text-on-surface">{s.title}</h3>
          <p className="text-sm text-on-surface-variant">{s.body}</p>
        </div>
      ))}
    </section>
  );
}
