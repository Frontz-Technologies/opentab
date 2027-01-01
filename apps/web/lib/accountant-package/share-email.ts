import { escapeHtml } from "@/lib/escape-html";
import { getShareTranslator } from "./share-i18n";

export type ShareLocale = "en" | "el" | "es";

/** Control characters and line separators become spaces; the result is cut to `max`. */
function sanitizeHeaderText(s: string, max: number): string {
  return s
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/**
 * Share email body; the password travels by a separate route, never here.
 * Company and period: control chars stripped in subject, escaped in HTML.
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
