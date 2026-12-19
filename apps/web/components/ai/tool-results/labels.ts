// Result card text comes from the books (client names, invoice numbers), so
// render it as plain text only.

/** Invisible characters a name can hold on its own (zero width, bidi marks). */
const BLANK = /^[\p{Z}\p{C}\s­͏᠎ㅤ]*$/u;

export function labelOrFallback(
  name: string | null | undefined,
  fallback: string,
): string {
  return name == null || BLANK.test(name) ? fallback : name.trim();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PREFIX: Record<string, string> = {
  invoice: "/invoices/",
  contact: "/contacts/",
  expense: "/expenses/",
};

/**
 * Link for a single record; null for aggregate sources (`issued:2026-01-01..`),
 * unknown types and non-UUID ids. The path comes from a fixed prefix, never from
 * tool text.
 */
export function safeHref(source: { type: string; id: string }): string | null {
  if (!Object.hasOwn(PREFIX, source.type) || !UUID.test(source.id)) return null;
  return `${PREFIX[source.type]}${source.id}`;
}

/**
 * "2026-03" as a short month name in the user's locale ("Mar", "Μαρ"), with
 * the year ("Mar 26") when the chart spans more than 12 months.
 */
export function monthLabel(
  month: string,
  locale: string,
  withYear = false,
): string {
  const [year, m] = month.split("-").map(Number);
  if (!Number.isFinite(year) || !(m >= 1 && m <= 12)) return month;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    ...(withYear ? { year: "2-digit" } : {}),
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, m - 1, 1)));
}
