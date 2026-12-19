import Link from "next/link";
import { useTranslations } from "next-intl";
import { syncNoticeState, type SyncRow } from "@/lib/sync-notice";

interface SyncStatusNoticeProps {
  /** Name of the connector, as the user knows it. */
  label: string;
  /** Where the user can fix it. */
  href: string;
  row: SyncRow;
  /** The last error in the user's words, shown with the "error" notice. */
  errorText?: string;
  now?: Date;
}

/**
 * Shows a notice when a connector (invoice mailbox, myDATA) failed its last run
 * or read nothing for a day; renders nothing when all is well.
 */
export function SyncStatusNotice({
  label,
  href,
  row,
  errorText,
  now,
}: SyncStatusNoticeProps) {
  const t = useTranslations("syncNotice");
  const state = syncNoticeState(row, now);
  if (!state) return null;
  return (
    <div
      role="alert"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warning/10 px-4 py-3 text-sm text-warning"
    >
      <p className="min-w-0">
        {state === "error"
          ? t("error", { label, detail: errorText ?? "" })
          : t("stale", { label })}
      </p>
      <Link
        href={href}
        className="font-medium underline-offset-4 hover:underline"
      >
        {t("open")}
      </Link>
    </div>
  );
}
