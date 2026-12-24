"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormError } from "@/components/auth/form-error";

interface ConsentCardProps {
  /** Already sanitized by the server. Rendered as plain text only. */
  clientName: string;
  clientHost: string;
  redirectHost: string | null;
  /** Show the box that lets the app suggest changes. Starts unticked. */
  canSuggest: boolean;
  /** Answers the authorize request; returns the address to go to. */
  onAnswer: (accept: boolean, suggest: boolean) => Promise<string | null>;
}

export function ConsentCard({
  clientName,
  clientHost,
  redirectHost,
  canSuggest,
  onAnswer,
}: ConsentCardProps) {
  const t = useTranslations("mcpConsent");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [suggest, setSuggest] = useState(false);

  async function answer(accept: boolean) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const url = await onAnswer(accept, accept && suggest);
      if (url) {
        window.location.href = url;
        return;
      }
      setError(t("error"));
    } catch {
      setError(t("error"));
    }
    setPending(false);
  }

  return (
    <div className="bg-surface-container-low rounded-2xl p-6 sm:p-8">
      <h1 className="font-headline text-2xl font-bold text-on-surface mb-2">
        {t("title")}
      </h1>
      <p className="text-on-surface-variant mb-6">{t("intro")}</p>

      <FormError message={error} />

      <dl className="rounded-xl bg-surface-container-lowest p-4 space-y-3 mb-6">
        <div>
          <dt className="text-xs text-on-surface-variant">{t("appLabel")}</dt>
          <dd
            data-testid="consent-client-name"
            className="text-xl font-bold text-on-surface [overflow-wrap:anywhere]"
          >
            {clientName}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-on-surface-variant">{t("hostLabel")}</dt>
          <dd
            data-testid="consent-client-host"
            className="font-mono text-sm text-on-surface break-all"
          >
            {clientHost}
          </dd>
        </div>
        {redirectHost && (
          <div>
            <dt className="text-xs text-on-surface-variant">
              {t("redirectLabel")}
            </dt>
            <dd
              data-testid="consent-redirect-host"
              className="font-mono text-sm text-on-surface break-all"
            >
              {redirectHost}
            </dd>
          </div>
        )}
      </dl>

      <div className="flex items-start gap-3 mb-4">
        <ShieldCheck className="h-5 w-5 text-primary shrink-0 mt-0.5" />
        <p className="text-sm text-on-surface">
          {t(suggest ? "permissionSuggest" : "permission")}
        </p>
      </div>
      {canSuggest && (
        <label
          htmlFor="consent-suggest"
          className="flex items-start gap-3 mb-4 min-h-11 text-sm text-on-surface"
        >
          <Checkbox
            id="consent-suggest"
            checked={suggest}
            onCheckedChange={(v) => setSuggest(v === true)}
            className="mt-0.5"
          />
          {t("suggestLabel")}
        </label>
      )}
      <p className="text-sm text-on-surface-variant mb-3">{t("caution")}</p>
      <p className="text-sm text-on-surface-variant mb-8">
        {t("disconnectHint")}
      </p>

      <div className="flex flex-col-reverse sm:flex-row gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => answer(false)}
          className="h-auto min-h-11 whitespace-normal py-2 text-center sm:flex-1"
        >
          {t("deny")}
        </Button>
        <Button
          type="button"
          disabled={pending}
          onClick={() => answer(true)}
          className="h-auto min-h-11 whitespace-normal py-2 text-center sm:flex-1"
        >
          {pending ? t("working") : t(suggest ? "allowSuggest" : "allow")}
        </Button>
      </div>
    </div>
  );
}
