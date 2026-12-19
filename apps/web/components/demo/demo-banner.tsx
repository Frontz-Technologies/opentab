import Link from "next/link";
import { getTranslations } from "next-intl/server";

export async function DemoBanner() {
  const t = await getTranslations("demo");
  return (
    <div
      data-testid="demo-banner"
      className="sticky top-0 z-30 flex items-center justify-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-xs text-on-surface"
    >
      <span>{t("bannerText")}</span>
      <Link
        href="/settings/account"
        className="text-primary hover:underline font-medium"
      >
        {t("bannerAction")}
      </Link>
    </div>
  );
}
