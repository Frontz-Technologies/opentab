"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { SettingsNav } from "./settings-nav";

export function SettingsMobileLayout() {
  const pathname = usePathname();
  const t = useTranslations("settingsNav");

  // On /settings index, show only the nav list
  const isIndex = pathname === "/settings";

  if (isIndex) {
    return (
      <div className="md:hidden">
        <SettingsNav />
      </div>
    );
  }

  // Determine the current section label
  const sectionLabels: Record<string, string> = {
    "/settings/organisation": t("organisation"),
    "/settings/periods": t("periods"),
    "/settings/general": t("general"),
    "/settings/account": t("account"),
    "/settings/appearance": t("appearance"),
    "/settings/integrations": t("integrations"),
  };

  const label =
    Object.entries(sectionLabels).find(([path]) =>
      pathname.startsWith(path),
    )?.[1] ?? t("organisation");

  return (
    <div className="flex items-center gap-3 mb-6 md:hidden">
      <Link
        href="/settings"
        className="flex items-center gap-1 text-on-surface/60 hover:text-on-surface transition-colors"
      >
        <ArrowLeft className="h-5 w-5" />
      </Link>
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {label}
      </h2>
    </div>
  );
}
