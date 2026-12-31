"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

/** Why the total of an expense is fixed, and where it can be changed. */
export function LockedNote({ mismatch }: { mismatch?: boolean }) {
  const t = useTranslations("expenses");
  return (
    <div
      role="note"
      className="space-y-1 rounded-lg bg-surface-container-high p-3 text-sm text-on-surface-variant"
    >
      <p>{t("totalLocked")}</p>
      {mismatch ? (
        <Link
          href="/inbox"
          className="text-primary underline underline-offset-2"
        >
          {t("lockedFix")}
        </Link>
      ) : (
        <p>{t("lockedReplace")}</p>
      )}
    </div>
  );
}
