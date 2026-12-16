import { useTranslations } from "next-intl";

interface PrivacyNoticeProps {
  /** The saved folder, or null before an account exists. */
  folder: string | null;
  maxAgeDays: number;
  ai: { on: boolean; provider: string | null };
  maxFileMb: number;
  maxPerMail: number;
}

/** What is read, kept and sent to the AI provider, in plain words. */
export function PrivacyNotice({
  folder,
  maxAgeDays,
  ai,
  maxFileMb,
  maxPerMail,
}: PrivacyNoticeProps) {
  const t = useTranslations("settings.mailbox.privacy");
  const sections = [
    {
      title: t("readTitle"),
      body: [
        t("readFolder", {
          folder: folder ?? t("folderNone"),
          days: maxAgeDays,
          size: maxFileMb,
          count: maxPerMail,
        }),
        t("readOnly"),
      ],
    },
    { title: t("keptTitle"), body: [t("kept")] },
    {
      title: t("aiTitle"),
      body: [
        ai.on
          ? t("aiOn", { provider: ai.provider ?? t("aiDefaultProvider") })
          : t("aiOff"),
      ],
    },
    { title: t("disconnectTitle"), body: [t("disconnect")] },
  ];

  return (
    <section
      aria-labelledby="mailbox-privacy"
      className="space-y-4 rounded-2xl bg-surface-container-low p-6"
    >
      <h2 id="mailbox-privacy" className="text-base font-semibold">
        {t("title")}
      </h2>
      {sections.map((s) => (
        <div key={s.title} className="space-y-1">
          <h3 className="text-sm font-medium text-on-surface">{s.title}</h3>
          {s.body.map((text) => (
            <p key={text} className="text-sm text-on-surface-variant">
              {text}
            </p>
          ))}
        </div>
      ))}
    </section>
  );
}
