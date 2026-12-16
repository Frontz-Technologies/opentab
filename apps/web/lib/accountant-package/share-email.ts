import { getShareTranslator } from "./share-i18n";

export type ShareLocale = "en" | "el" | "es";

/** Control characters and line separators become spaces; the result is cut to `max`. */
export function sanitizeHeaderText(s: string, max: number): string {
  return s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The email that carries the link. It takes no password: the password goes
 * by another route. Company and period reach the subject only after control
 * characters are removed, and reach the HTML only escaped.
 */
export async function buildShareEmail(input: {
  company: string;
  period: string;
  link: string;
  expiresAt: Date;
  locale: ShareLocale;
}): Promise<{ subject: string; text: string; html: string }> {
  const t = await getShareTranslator(input.locale, "email");
  const company = sanitizeHeaderText(input.company, 80);
  const date = input.expiresAt.toISOString().slice(0, 10);
  const intro = t("intro", { company, period: input.period });
  const valid = t("validUntil", { date });
  const passwordNote = t("passwordNote");

  return {
    subject: sanitizeHeaderText(
      t("subject", { company, period: input.period }),
      120,
    ),
    text: [intro, input.link, valid, passwordNote].join("\n\n"),
    html: [
      `<p>${escapeHtml(intro)}</p>`,
      `<p><a href="${escapeHtml(input.link)}">${escapeHtml(input.link)}</a></p>`,
      `<p>${escapeHtml(valid)}</p>`,
      `<p>${escapeHtml(passwordNote)}</p>`,
    ].join("\n"),
  };
}
