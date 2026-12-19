import { LoginForm } from "./login-form";
import { LegalFooter } from "@/components/auth/legal-footer";

// Server wrapper: reads LEGAL_*_URL env on the server and passes the rendered
// footer (or null) to the client form.

export default function LoginPage() {
  return (
    <LoginForm
      publicRegistration={process.env.PUBLIC_REGISTRATION !== "off"}
      legalFooter={<LegalFooter />}
    />
  );
}
