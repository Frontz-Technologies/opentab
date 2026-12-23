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
  let resolved: ValidLocale | undefined;
  try {
    // A signed-in user's own language wins: the cookie belongs to the browser,
    // and somebody else may have saved another language on it.
    const stored = (await getSession())?.user.locale;
    if (isValid(stored)) resolved = stored;
  } catch (err) {
    // i18n resolution should not be load-bearing for availability —
    // fall through to the cookie, then "en", if the session lookup fails.
    console.warn("[i18n] locale fallback session lookup failed", err);
  }

  if (!resolved) {
    const cookieValue = (await cookies()).get("locale")?.value;
    if (isValid(cookieValue)) resolved = cookieValue;
  }

  const locale: ValidLocale = resolved ?? "en";

  return {
    locale,
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
