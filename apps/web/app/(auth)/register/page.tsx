import { notFound } from "next/navigation";
import { RegisterClient } from "./register-client";
import { LegalFooter } from "@/components/auth/legal-footer";
import { getLegalUrls } from "@/lib/config/legal";

// Server wrapper: resolves LEGAL_*_URL for the client form. Consent text and
// footer render only when both URLs are set (no dead links).

export default function RegisterPage() {
  if (process.env.PUBLIC_REGISTRATION === "off") notFound();
  const { termsUrl, privacyUrl } = getLegalUrls();
  return (
    <RegisterClient
      termsUrl={termsUrl}
      privacyUrl={privacyUrl}
      legalFooter={<LegalFooter />}
    />
  );
}
