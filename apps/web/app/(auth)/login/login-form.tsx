"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Landmark } from "lucide-react";
import { signIn } from "@/lib/auth-client";
import { authErrorMessage, trackRetryAfter } from "@/lib/auth-errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { FormError } from "@/components/auth/form-error";
import { useOAuthContinue } from "@/hooks/use-oauth-continue";
import { getDemoCredentialsAction } from "./actions";

interface LoginFormProps {
  publicRegistration: boolean;
  // Whether to offer the demo sign-in. Read on the server for each request.
  demoEnabled: boolean;
  // Server-rendered legal footer slot. Renders only when at least one
  // of LEGAL_TERMS_URL / LEGAL_PRIVACY_URL is set on the server.
  legalFooter?: ReactNode;
}

export function LoginForm({
  publicRegistration,
  demoEnabled,
  legalFooter,
}: LoginFormProps) {
  const router = useRouter();
  const oauth = useOAuthContinue();
  const t = useTranslations("auth");
  const tDemo = useTranslations("demo");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const wait = trackRetryAfter();
      const result = await signIn.email({
        email,
        password,
        fetchOptions: wait.fetchOptions,
      });
      if (result.error) {
        setError(authErrorMessage(t, result.error, wait.seconds()));
      } else {
        // An outside app's authorize request continues where the server says.
        const next = oauth.nextUrl(result.data);
        if (next) window.location.href = next;
        else {
          router.push("/dashboard");
          // The root layout sets <html lang> from the signed-in user.
          router.refresh();
        }
      }
    } catch {
      setError(t("somethingWentWrong"));
    } finally {
      setLoading(false);
    }
  }

  async function handleTryDemo() {
    setError("");
    setDemoLoading(true);
    try {
      const result = await getDemoCredentialsAction();
      if ("unavailable" in result) {
        setError(tDemo("cannotStart"));
        return;
      }
      setEmail(result.email);
      setPassword(result.password);
      const wait = trackRetryAfter();
      const signInResult = await signIn.email({
        email: result.email,
        password: result.password,
        fetchOptions: wait.fetchOptions,
      });
      if (signInResult.error) {
        setError(authErrorMessage(t, signInResult.error, wait.seconds()));
      } else {
        // router.replace, not push: the getDemoCredentials server action's
        // revalidation of /login can race with, and cancel, a push navigation.
        router.replace("/dashboard");
        router.refresh();
      }
    } catch {
      setError(t("somethingWentWrong"));
    } finally {
      setDemoLoading(false);
    }
  }

  return (
    <div className="bg-surface-container-low rounded-2xl p-8">
      {/* Mobile logo — hidden on desktop */}
      <div className="flex lg:hidden items-center gap-3 mb-8">
        <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary to-primary-container flex items-center justify-center">
          <Landmark className="h-5 w-5 text-on-primary" />
        </div>
        <span className="font-headline text-xl font-bold text-on-surface">
          OpenTab
        </span>
      </div>

      <h1 className="font-headline text-3xl font-bold text-on-surface mb-2">
        {t("welcomeBack")}
      </h1>
      <p className="text-on-surface-variant mb-8">{t("loginSubtitle")}</p>

      <FormError message={error} />

      {demoEnabled && (
        <div
          data-testid="login-demo-card"
          className="mb-6 rounded-xl border border-primary/30 bg-primary-container/10 p-4"
        >
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <p className="text-sm font-medium text-on-surface">
                {tDemo("loginCardTitle")}
              </p>
              <p className="text-xs text-on-surface-variant mt-1">
                {tDemo("loginCardBody")}
              </p>
              <Button
                type="button"
                onClick={handleTryDemo}
                disabled={demoLoading || loading}
                className="mt-3 h-9 px-4 text-sm"
              >
                {demoLoading
                  ? tDemo("loginCardLoading")
                  : tDemo("loginCardAction")}
              </Button>
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="email" className="text-on-surface-variant">
            {t("email")}
          </Label>
          <Input
            id="email"
            type="email"
            placeholder={t("emailPlaceholder")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="password" className="text-on-surface-variant">
              {t("password")}
            </Label>
            <Link
              href="/forgot-password"
              className="text-sm text-primary hover:text-primary-container transition-colors"
            >
              {t("forgotPassword")}
            </Link>
          </div>
          <PasswordInput
            id="password"
            placeholder="••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

        <Button
          type="submit"
          disabled={loading || !email.trim() || !password.trim()}
          className="w-full h-12 bg-primary text-on-primary font-bold text-base border-none hover:opacity-90"
        >
          {loading ? t("signingIn") : t("login")}
        </Button>
      </form>

      {publicRegistration && (
        <p className="mt-6 text-center text-on-surface-variant text-sm">
          {t("noAccount")}{" "}
          <Link
            href={`/register${oauth.search}`}
            className="text-primary hover:text-primary-container transition-colors font-medium"
          >
            {t("register")}
          </Link>
        </p>
      )}

      {legalFooter}
    </div>
  );
}
