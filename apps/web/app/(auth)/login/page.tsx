import { LoginForm } from "./login-form";
import { LegalFooter } from "@/components/auth/legal-footer";
import { isDemoModeEnabled } from "@/lib/demo";

// Server wrapper: reads LEGAL_*_URL and DEMO_SAMPLE_DATA_ENABLED on the server,
// per request, and passes the rendered footer (or null) and the demo switch to
// the client form.

export default function LoginPage() {
  return (
    <LoginForm
      publicRegistration={process.env.PUBLIC_REGISTRATION !== "off"}
      demoEnabled={isDemoModeEnabled()}
      legalFooter={<LegalFooter />}
    />
  );
}
