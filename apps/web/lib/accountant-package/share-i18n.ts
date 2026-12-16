import { createTranslator } from "use-intl/core";
import type { ShareLocale } from "./share-email";

const LOCALES: readonly ShareLocale[] = ["en", "el", "es"];

/**
 * The best supported language from an Accept-Language header, `en` when
 * none matches. The share page reads this header, never the session or the
 * locale cookie, so a visitor and a signed-in owner see the same page.
 */
export function pickShareLocale(acceptLanguage: string | null): ShareLocale {
  if (!acceptLanguage) return "en";
  const ranked = acceptLanguage
    .slice(0, 300)
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params
        .map((p) => p.trim())
        .find((p) => p.startsWith("q="))
        ?.slice(2);
      const weight = q === undefined ? 1 : Number(q);
      return {
        lang: tag.trim().toLowerCase().split("-")[0],
        weight: Number.isFinite(weight) ? weight : 0,
        index,
      };
    })
    .filter((entry) => entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const { lang } of ranked) {
    const match = LOCALES.find((l) => l === lang);
    if (match) return match;
  }
  return "en";
}

/** A translator for a share namespace (page or email) in a fixed locale. */
export async function getShareTranslator(
  locale: ShareLocale,
  section: "public" | "email" = "public",
) {
  const messages = (await import(`../../messages/${locale}.json`)).default;
  return createTranslator({
    locale,
    messages,
    namespace: `accountantShare.${section}`,
  });
}
