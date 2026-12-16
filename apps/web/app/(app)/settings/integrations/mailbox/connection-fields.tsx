"use client";

import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isMicrosoftHost } from "./error-message";
import type { PresetOption, Values } from "./form-values";

interface ConnectionFieldsProps {
  v: Values;
  presets: PresetOption[];
  /** A password is saved and the destination is unchanged. */
  passwordKept: boolean;
  /** The destination changed, so the saved password is not reused. */
  again: boolean;
  set: (patch: Partial<Values>) => void;
}

/** Provider, server, port, security, user name and password. */
export function ConnectionFields({
  v,
  presets,
  passwordKept,
  again,
  set,
}: ConnectionFieldsProps) {
  const t = useTranslations("settings.mailbox");
  const microsoft = isMicrosoftHost(v.host);
  function pickPreset(id: string) {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    set({
      preset: id,
      host: p.host ?? "",
      port: String(p.port),
      security: p.security,
    });
  }

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="mailbox-preset">{t("presetLabel")}</Label>
        <Select value={v.preset} onValueChange={pickPreset}>
          <SelectTrigger id="mailbox-preset" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {presets.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {t(`presetNames.${p.id}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-on-surface-variant">
          {t(`presets.${v.preset}`)}
        </p>
        {microsoft && (
          <p role="status" className="text-sm text-warning">
            {t("presets.passwordNotAccepted")}{" "}
            {t("presets.useForwardingOrUpload")}
          </p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="mailbox-host">{t("hostLabel")}</Label>
          <Input
            id="mailbox-host"
            value={v.host}
            maxLength={253}
            autoComplete="off"
            onChange={(e) => set({ host: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="mailbox-port">{t("portLabel")}</Label>
          <Input
            id="mailbox-port"
            type="number"
            inputMode="numeric"
            value={v.port}
            onChange={(e) => set({ port: e.target.value })}
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="mailbox-security">{t("securityLabel")}</Label>
        <Select
          value={v.security}
          onValueChange={(s) => set({ security: s as Values["security"] })}
        >
          <SelectTrigger id="mailbox-security" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="tls">{t("security.tls")}</SelectItem>
            <SelectItem value="starttls">{t("security.starttls")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="mailbox-username">{t("usernameLabel")}</Label>
        <Input
          id="mailbox-username"
          value={v.username}
          maxLength={255}
          autoComplete="off"
          onChange={(e) => set({ username: e.target.value })}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="mailbox-password">{t("passwordLabel")}</Label>
        <PasswordInput
          id="mailbox-password"
          value={v.password}
          maxLength={1000}
          placeholder={passwordKept ? t("passwordKept") : ""}
          autoComplete="new-password"
          onChange={(e) => set({ password: e.target.value })}
        />
        <p className="text-xs text-on-surface-variant">
          {again ? t("passwordAgain") : t("passwordHelp")}
        </p>
      </div>
    </>
  );
}
