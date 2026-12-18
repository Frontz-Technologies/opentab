const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A stored day (`YYYY-MM-DD`) written for the reader's locale. Anything that
 * is not a real calendar day in that form is returned as it came.
 */
export function formatDay(
  iso: string | null,
  format: {
    dateTime(
      date: Date,
      options: { dateStyle: "medium"; timeZone: string },
    ): string;
  },
): string | null {
  if (iso === null) return null;
  if (!ISO_DAY.test(iso)) return iso;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    return iso;
  }
  return format.dateTime(date, { dateStyle: "medium", timeZone: "UTC" });
}
