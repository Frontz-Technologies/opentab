"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { formatUserDateTime, type UserFormatPrefs } from "@/lib/user-format";
import { getShareActivity } from "./share-actions";

const EVENT_KEYS: Record<string, string> = {
  "accountant_package.share_created": "created",
  "accountant_package.share_opened": "opened",
  "accountant_package.share_downloaded": "downloaded",
  "accountant_package.share_emailed": "emailed",
  "accountant_package.share_locked": "locked",
  "accountant_package.share_revoked": "revoked",
};

type Events = Array<{ id: string; type: string; at: string }>;

/** The share audit list: what happened and when, in the user's time zone. */
export function ShareActivity({
  packageId,
  refreshKey,
  format,
}: {
  packageId: string;
  /** Changes when the list should be loaded again. */
  refreshKey: number;
  format: Pick<UserFormatPrefs, "dateFormat" | "timeZone">;
}) {
  const t = useTranslations("accountantShare.dialog");
  const [events, setEvents] = useState<Events | null>(null);

  useEffect(() => {
    let cancelled = false;
    getShareActivity(packageId)
      .then((result) => {
        if (!cancelled) setEvents(result.success ? result.events : []);
      })
      .catch(() => {
        if (!cancelled) setEvents([]);
      });
    return () => {
      cancelled = true;
    };
  }, [packageId, refreshKey]);

  if (events === null) return null;
  return (
    <div className="flex flex-col gap-1.5" data-testid="share-activity">
      <h3 className="text-sm font-medium text-on-surface">
        {t("activityTitle")}
      </h3>
      {events.length === 0 ? (
        <p className="text-xs text-on-surface-variant">{t("activityEmpty")}</p>
      ) : (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto text-xs text-on-surface-variant">
          {events.map((event) => (
            <li key={event.id} data-event={event.type}>
              {formatUserDateTime(new Date(event.at), format)}{" "}
              {EVENT_KEYS[event.type]
                ? t(`events.${EVENT_KEYS[event.type]}`)
                : event.type}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
