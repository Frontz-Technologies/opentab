// Operator-configured legal URLs shared by the login and register pages. Only
// http(s) values survive; anything else is dropped to avoid an XSS vector.

export interface LegalUrls {
  termsUrl: string | null;
  privacyUrl: string | null;
}

function safeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getLegalUrls(): LegalUrls {
  return {
    termsUrl: safeHttpUrl(process.env.LEGAL_TERMS_URL),
    privacyUrl: safeHttpUrl(process.env.LEGAL_PRIVACY_URL),
  };
}
