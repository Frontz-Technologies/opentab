import { useTranslations } from "next-intl";

/** The MARK the tax system gave a credit note it confirmed; shown whether or not sending is on. */
export function MydataMark({ mark }: { mark: string | null }) {
  const t = useTranslations("creditNotes");
  if (!mark) return null;
  return (
    <p className="text-sm text-on-surface/60">
      {t("mydataReported")}{" "}
      <span className="font-mono text-on-surface">{mark}</span>
    </p>
  );
}
