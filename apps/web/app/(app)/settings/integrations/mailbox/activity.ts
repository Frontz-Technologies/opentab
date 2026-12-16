/**
 * What the last runs did, read from the saved counts. The counts are JSON the
 * worker wrote, so every field is checked: a missing or odd value becomes an
 * empty one and never throws.
 */

export interface ActivityItem {
  reason: string;
  name: string;
  /** ISO day of the mail, or null. */
  date: string | null;
}

export interface Activity {
  received: number;
  known: number;
  skipped: number;
  recentSkipped: ActivityItem[];
  /** Mails given up after repeated failures: date only. */
  givenUp: ActivityItem[];
  pausedBy: "run_limit" | "day_limit" | null;
}

const MAX_ITEMS = 20;

const count = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

function items(raw: unknown): ActivityItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_ITEMS).flatMap((r): ActivityItem[] => {
    if (typeof r !== "object" || r === null) return [];
    const { reason, name, date } = r as Record<string, unknown>;
    return [
      {
        reason: typeof reason === "string" ? reason : "",
        name: typeof name === "string" ? name : "",
        date: typeof date === "string" ? date : null,
      },
    ];
  });
}

export function readActivity(raw: unknown): Activity {
  const c = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    received: count(c.received),
    known: count(c.known),
    skipped: count(c.skipped),
    recentSkipped: items(c.recentSkipped),
    givenUp: items(c.givenUp),
    pausedBy:
      c.pausedBy === "run_limit" || c.pausedBy === "day_limit"
        ? c.pausedBy
        : null,
  };
}
