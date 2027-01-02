import { LoginForm } from "./login-form";
import { LegalFooter } from "@/components/auth/legal-footer";
import { isDemoModeEnabled } from "@/lib/demo";

// Reads LEGAL_*_URL and DEMO_SAMPLE_DATA_ENABLED per request on the server.

export default function LoginPage() {
  return (
    <LoginForm
      publicRegistration={process.env.PUBLIC_REGISTRATION !== "off"}
      demoEnabled={isDemoModeEnabled()}
      legalFooter={<LegalFooter />}
    />
  );
}
