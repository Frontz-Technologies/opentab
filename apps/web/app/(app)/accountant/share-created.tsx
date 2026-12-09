"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatUserDate, type UserFormatPrefs } from "@/lib/user-format";
import { emailShareLink, type CreateShareResult } from "./share-actions";

type Created = Extract<CreateShareResult, { success: true }>;

function CopyField({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}) {
  const t = useTranslations("accountantShare.dialog");
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      // Clipboard blocked (plain HTTP, no permission): the value stays
      // selectable in the field.
      setState("failed");
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={testId} className="text-sm font-medium text-on-surface">
        {label}
      </label>
      <div className="flex gap-2">
        <Input
          readOnly
          value={value}
          id={testId}
          data-testid={testId}
          onFocus={(e) => e.currentTarget.select()}
          className="h-9 font-mono"
        />
        <Button
          type="button"
          variant="outline"
          size="lg"
          onClick={copy}
          data-testid={`${testId}-copy`}
        >
          {state === "copied" ? t("copied") : t("copy")}
        </Button>
      </div>
      {state === "failed" && (
        <p className="text-xs text-error">{t("copyFailed")}</p>
      )}
    </div>
  );
}

/** The link and the password, shown once, with the email option. */
export function ShareCreated({
  packageId,
  created,
  format,
}: {
  packageId: string;
  created: Created;
  format: UserFormatPrefs;
}) {
  const t = useTranslations("accountantShare.dialog");
  const [recipient, setRecipient] = useState("");
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [mailState, setMailState] = useState<string>("idle");

  const displayLink = created.link ?? `/share/package/${created.token}`;

  async function send() {
    if (sending) return;
    setSending(true);
    setConfirming(false);
    setMailState("idle");
    try {
      const result = await emailShareLink({
        packageId,
        token: created.token,
        recipient,
        confirmed: true,
      });
      setMailState(result.success ? "sent" : result.error);
    } catch {
      setMailState("sendFailed");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {created.link === null && (
        <p role="alert" className="text-sm text-error">
          {t("noBaseUrl")}
        </p>
      )}
      {created.privateHost && (
        <p role="alert" className="text-sm text-error">
          {t("privateHost")}
        </p>
      )}
      <CopyField
        label={t("linkLabel")}
        value={displayLink}
        testId="share-link"
      />
      <CopyField
        label={t("passwordLabel")}
        value={created.password}
        testId="share-password-value"
      />
      <p className="text-sm text-on-surface-variant">{t("passwordNote")}</p>
      <p className="text-sm text-on-surface-variant">
        {t("expiresOn", {
          date: formatUserDate(new Date(created.expiresAt), format),
        })}
      </p>

      {created.emailAvailable && (
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="share-email-input"
            className="text-sm font-medium text-on-surface"
          >
            {t("emailLabel")}
          </label>
          <div className="flex gap-2">
            <Input
              id="share-email-input"
              type="email"
              value={recipient}
              maxLength={254}
              onChange={(e) => {
                setRecipient(e.target.value);
                setConfirming(false);
              }}
              data-testid="share-email-input"
              className="h-9"
            />
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={sending || recipient.trim() === ""}
              onClick={() => setConfirming(true)}
              data-testid="share-email-send"
            >
              {sending ? t("emailSending") : t("emailSend")}
            </Button>
          </div>
          {confirming && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-on-surface">
                {t("emailConfirm", { email: recipient.trim() })}
              </p>
              <Button
                type="button"
                size="lg"
                onClick={send}
                data-testid="share-email-confirm"
              >
                {t("emailConfirmYes")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="lg"
                onClick={() => setConfirming(false)}
              >
                {t("cancel")}
              </Button>
            </div>
          )}
          <p className="text-xs text-on-surface-variant">{t("emailHint")}</p>
          {mailState === "sent" && (
            <p role="status" className="text-sm text-primary">
              {t("emailSent")}
            </p>
          )}
          {mailState !== "idle" && mailState !== "sent" && (
            <p role="alert" className="text-sm text-error">
              {t(`error.${mailState}`)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
