import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";
import { getSession } from "@/lib/session";

const VALID_LOCALES = ["en", "el", "es"] as const;
type ValidLocale = (typeof VALID_LOCALES)[number];

function isValid(value: unknown): value is ValidLocale {
  return (
    typeof value === "string" &&
    (VALID_LOCALES as readonly string[]).includes(value)
  );
}

export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const cookieValue = cookieStore.get("locale")?.value;

  let resolved: ValidLocale | undefined = isValid(cookieValue)
    ? cookieValue
    : undefined;

  if (!resolved) {
    try {
      // The session already holds the stored language preference.
      const stored = (await getSession())?.user.locale;
      if (isValid(stored)) resolved = stored;
    } catch (err) {
      // i18n resolution should not be load-bearing for availability —
      // fall through to "en" if the session lookup fails for any reason.
      console.warn("[i18n] locale fallback session lookup failed", err);
    }
  }

  const locale: ValidLocale = resolved ?? "en";

  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
