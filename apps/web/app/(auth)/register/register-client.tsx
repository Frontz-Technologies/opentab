"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Landmark } from "lucide-react";
import { signUp } from "@/lib/auth-client";
import { authErrorMessage, trackRetryAfter } from "@/lib/auth-errors";
import { suggestedCurrency, type SupportedCurrencyCode } from "@/lib/currency";
import { useOAuthContinue } from "@/hooks/use-oauth-continue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { CountryCombobox } from "@/components/forms/country-combobox";
import { CurrencyCombobox } from "@/components/ui/currency-combobox";
import { FormError } from "@/components/auth/form-error";

interface RegisterClientProps {
  // Server passes null when LEGAL_TERMS_URL or LEGAL_PRIVACY_URL is unset. The
  // consent text needs both links to render.
  termsUrl: string | null;
  privacyUrl: string | null;
  legalFooter?: ReactNode;
}

export function RegisterClient({
  termsUrl,
  privacyUrl,
  legalFooter,
}: RegisterClientProps) {
  const router = useRouter();
  const oauth = useOAuthContinue();
  const t = useTranslations("auth");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [country, setCountry] = useState("");
  const [currency, setCurrency] = useState<SupportedCurrencyCode | "">("");
  // Once the person has picked a currency, the country never touches it.
  const [currencyPicked, setCurrencyPicked] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  function handleCountryChange(code: string) {
    setCountry(code);
    if (!currencyPicked) {
      setCurrency(suggestedCurrency(code) ?? "");
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (password !== confirmPassword) {
      setError(t("passwordMismatch"));
      return;
    }

    if (password.length < 8) {
      setError(t("passwordTooShort"));
      return;
    }

    setLoading(true);

    try {
      const wait = trackRetryAfter();
      const result = await signUp.email({
        name,
        email,
        password,
        // Spread: Better Auth types its own body fields only.
        ...{ country, currency },
        fetchOptions: wait.fetchOptions,
      });
      if (result.error) {
        setError(authErrorMessage(t, result.error, wait.seconds()));
      } else {
        const next = oauth.nextUrl(result.data);
        if (next) window.location.href = next;
        else router.push("/dashboard");
      }
    } catch {
      setError(t("somethingWentWrong"));
    } finally {
      setLoading(false);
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
        {t("createYourAccount")}
      </h1>
      <p className="text-on-surface-variant mb-8">{t("registerSubtitle")}</p>

      <FormError message={error} />

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="name" className="text-on-surface-variant">
            {t("name")}
          </Label>
          <Input
            id="name"
            type="text"
            placeholder={t("namePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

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
          <Label className="text-on-surface-variant">
            {t("businessCountry")}
          </Label>
          <CountryCombobox
            value={country}
            onChange={handleCountryChange}
            ariaLabel={t("businessCountry")}
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

        <div className="space-y-2">
          <Label className="text-on-surface-variant">
            {t("booksCurrency")}
          </Label>
          <CurrencyCombobox
            value={currency || undefined}
            onChange={(next) => {
              setCurrency(next);
              setCurrencyPicked(true);
            }}
            ariaLabel={t("booksCurrency")}
            ariaDescribedBy="books-currency-hint"
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
          <p
            id="books-currency-hint"
            className="text-xs text-on-surface-variant/60"
          >
            {t("booksCurrencyHint")}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="password" className="text-on-surface-variant">
            {t("password")}
          </Label>
          <PasswordInput
            id="password"
            placeholder={t("passwordAtLeast8")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirmPassword" className="text-on-surface-variant">
            {t("confirmPassword")}
          </Label>
          <PasswordInput
            id="confirmPassword"
            placeholder="••••••••"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            className="bg-surface-container-lowest border-none focus:bg-surface-container-high transition-colors h-12"
          />
        </div>

        {termsUrl && privacyUrl && (
          <p className="text-xs text-on-surface-variant/60 text-center">
            {t.rich("legalConsent", {
              terms: (chunks) => (
                <a
                  href={termsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:text-primary-container transition-colors"
                >
                  {chunks}
                </a>
              ),
              privacy: (chunks) => (
                <a
                  href={privacyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:text-primary-container transition-colors"
                >
                  {chunks}
                </a>
              ),
            })}
          </p>
        )}

        <Button
          type="submit"
          disabled={
            loading ||
            !name.trim() ||
            !email.trim() ||
            !password.trim() ||
            !confirmPassword.trim() ||
            !country ||
            !currency
          }
          className="w-full h-12 bg-primary text-on-primary font-bold text-base border-none hover:opacity-90"
        >
          {loading ? t("creatingAccount") : t("register")}
        </Button>
      </form>

      <p className="mt-6 text-center text-on-surface-variant text-sm">
        {t("hasAccount")}{" "}
        <Link
          href={`/login${oauth.search}`}
          className="text-primary hover:text-primary-container transition-colors font-medium"
        >
          {t("login")}
        </Link>
      </p>

      {legalFooter}
    </div>
  );
}
