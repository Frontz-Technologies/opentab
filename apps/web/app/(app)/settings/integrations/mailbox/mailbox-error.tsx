"use client";

import { useTranslations } from "next-intl";
import { isMicrosoftHost, mailboxErrorKey } from "./error-message";

/**
 * A mailbox error code in plain words. A refused login also gets the
 * provider's own help, because the module cannot tell a wrong password from a
 * provider that blocks this kind of login. Microsoft hosts get their own text.
 */
export function MailboxError({
  code,
  host,
  preset,
}: {
  code: string;
  host: string;
  preset: string;
}) {
  const t = useTranslations("settings.mailbox");
  const refused = code === "auth_failed";
  const microsoft = refused && isMicrosoftHost(host);
  return (
    <div
      role="alert"
      className="space-y-1 rounded-xl bg-error/10 px-4 py-3 text-sm text-error"
    >
      <p>{t(mailboxErrorKey(code))}</p>
      {microsoft && (
        <p>
          {t("presets.passwordNotAccepted")}{" "}
          {t("presets.useForwardingOrUpload")}
        </p>
      )}
      {refused && !microsoft && <p>{t(`presets.${preset}`)}</p>}
    </div>
  );
}
