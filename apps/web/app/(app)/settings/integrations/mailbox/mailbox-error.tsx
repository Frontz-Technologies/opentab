"use client";

import { useTranslations } from "next-intl";
import { isMicrosoftHost, mailboxErrorKey } from "./error-message";

/**
 * A wrong password cannot be told from a provider block, so a refused login
 * also gets provider help.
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
  const tCommon = useTranslations("common");
  const refused = code === "auth_failed";
  const microsoft = refused && isMicrosoftHost(host);
  return (
    <div
      role="alert"
      className="space-y-1 rounded-xl bg-error/10 px-4 py-3 text-sm text-error"
    >
      <p>
        {code === "forbidden"
          ? tCommon("noPermission")
          : code === "demo"
            ? tCommon("demoNotAvailable")
            : t(mailboxErrorKey(code))}
      </p>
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
