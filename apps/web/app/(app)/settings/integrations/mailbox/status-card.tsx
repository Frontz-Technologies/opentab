import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { readActivity, type ActivityItem } from "./activity";
import { MailboxError } from "./mailbox-error";

interface StatusCardProps {
  account: { enabled: boolean; host: string; preset: string };
  sync: {
    lastSuccessAt: Date | null;
    lastError: string | null;
    lastCounts: unknown;
  } | null;
  /** Mail files still being read, and mail files a person has to look at. */
  reads: { waiting: number; needsAttention: number };
  limits: { perRun: number; perDay: number };
  /** The user's time zone, for the time of the last read. */
  timeZone: string;
}

const REASONS = new Set([
  "nested_mail",
  "inline_image",
  "too_small",
  "too_large",
  "too_many",
  "bad_type",
  "too_complex",
  "handler_failed",
]);

/** What the last runs did. File names are shown as plain text only. */
export function StatusCard({
  account,
  sync,
  reads,
  limits,
  timeZone,
}: StatusCardProps) {
  const t = useTranslations("settings.mailbox.status");
  const format = useFormatter();
  const activity = readActivity(sync?.lastCounts);

  const day = (iso: string | null) =>
    iso && !Number.isNaN(Date.parse(iso))
      ? format.dateTime(new Date(iso), { dateStyle: "medium", timeZone: "UTC" })
      : t("noDate");
  const reason = (r: string) => t(`reasons.${REASONS.has(r) ? r : "other"}`);
  const skipped = (i: ActivityItem) =>
    i.name
      ? t("skippedItem", {
          name: i.name,
          reason: reason(i.reason),
          date: day(i.date),
        })
      : t("skippedMail", { reason: reason(i.reason), date: day(i.date) });

  return (
    <section
      aria-labelledby="mailbox-status"
      className="space-y-4 rounded-2xl bg-surface-container-low p-6"
    >
      <h2 id="mailbox-status" className="text-base font-semibold">
        {t("title")}
      </h2>

      {!account.enabled && (
        <p role="status" className="text-sm text-warning">
          {t("paused")}
        </p>
      )}
      {sync?.lastError && (
        <MailboxError
          code={sync.lastError}
          host={account.host}
          preset={account.preset}
        />
      )}
      {activity.pausedBy && (
        <p role="status" className="text-sm text-warning">
          {activity.pausedBy === "run_limit"
            ? t("runLimit", { count: limits.perRun })
            : t("dayLimit", { count: limits.perDay })}
        </p>
      )}

      {sync?.lastSuccessAt ? (
        <div className="space-y-1 text-sm text-on-surface-variant">
          <p>
            {t("lastRead", {
              when: format.dateTime(sync.lastSuccessAt, {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone,
              }),
            })}
          </p>
          <p>
            {t("lastRun", {
              received: activity.received,
              known: activity.known,
              skipped: activity.skipped,
            })}
          </p>
        </div>
      ) : (
        <p className="text-sm text-on-surface-variant">{t("never")}</p>
      )}

      <div className="space-y-1 text-sm text-on-surface-variant">
        <p>{t("waiting", { count: reads.waiting })}</p>
        <p>
          {t("attention", { count: reads.needsAttention })}{" "}
          <Link
            href="/documents?tab=todo"
            className="text-primary underline-offset-4 hover:underline"
          >
            {t("todoLink")}
          </Link>
        </p>
      </div>

      {activity.recentSkipped.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t("skippedTitle")}</h3>
          <ul className="space-y-1 text-sm text-on-surface-variant">
            {activity.recentSkipped.map((i, n) => (
              <li key={n} className="break-words">
                {skipped(i)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {activity.givenUp.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{t("givenUpTitle")}</h3>
          <p className="text-sm text-on-surface-variant">{t("givenUpBody")}</p>
          <ul className="space-y-1 text-sm text-on-surface-variant">
            {activity.givenUp.map((i, n) => (
              <li key={n}>{t("givenUpItem", { date: day(i.date) })}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
