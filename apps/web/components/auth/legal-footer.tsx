// Server component rendering the Terms · Privacy line on auth screens. Returns
// null when no LEGAL_*_URL is set, so self-hosters avoid dead links.

import { getTranslations } from "next-intl/server";
import { getLegalUrls } from "@/lib/config/legal";

export async function LegalFooter() {
  const { termsUrl, privacyUrl } = getLegalUrls();

  if (!termsUrl && !privacyUrl) return null;

  const t = await getTranslations("auth");

  return (
    <p className="mt-4 text-center text-on-surface-variant/60 text-xs">
      {termsUrl && (
        <a
          href={termsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-on-surface-variant transition-colors"
        >
          {t("terms")}
        </a>
      )}
      {termsUrl && privacyUrl && " · "}
      {privacyUrl && (
        <a
          href={privacyUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-on-surface-variant transition-colors"
        >
          {t("privacy")}
        </a>
      )}
    </p>
  );
}
