"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { disconnectMailbox, saveMailbox, testMailbox } from "./actions";
import { DisconnectDialog } from "./disconnect-dialog";
import { FolderField, type FolderOption } from "./folder-field";
import { MailboxError } from "./mailbox-error";
import { isMicrosoftHost } from "./error-message";

/** What the browser may know about the saved account. Never the password. */
export interface SavedMailbox {
  preset: string;
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  folder: string;
  maxAgeDays: number;
  enabled: boolean;
}

export interface PresetOption {
  id: string;
  host: string | null;
  port: number;
  security: "tls" | "starttls";
}

interface Values {
  preset: string;
  host: string;
  port: string;
  security: "tls" | "starttls";
  username: string;
  password: string;
  folder: string;
  maxAgeDays: string;
  enabled: boolean;
}

function initialValues(account: SavedMailbox | null): Values {
  return {
    preset: account?.preset ?? "gmail",
    host: account?.host ?? "imap.gmail.com",
    port: String(account?.port ?? 993),
    security: account?.security ?? "tls",
    username: account?.username ?? "",
    password: "",
    folder: account?.folder ?? "INBOX",
    maxAgeDays: String(account?.maxAgeDays ?? 60),
    enabled: account?.enabled ?? true,
  };
}

/** The user typed a different server, port, security or user name. */
function destinationChanged(account: SavedMailbox | null, v: Values): boolean {
  return (
    account !== null &&
    (account.host !== v.host.trim().toLowerCase() ||
      account.port !== Number(v.port) ||
      account.security !== v.security ||
      account.username !== v.username.trim())
  );
}

export function MailboxForm({
  account,
  presets,
}: {
  account: SavedMailbox | null;
  presets: PresetOption[];
}) {
  const t = useTranslations("settings.mailbox");
  const [v, setV] = useState<Values>(() => initialValues(account));
  const [folders, setFolders] = useState<FolderOption[] | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const set = (patch: Partial<Values>) =>
    setV((prev) => ({ ...prev, ...patch }));
  const again = destinationChanged(account, v);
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

  const connection = () => ({
    host: v.host,
    port: Number(v.port),
    security: v.security,
    username: v.username,
    password: v.password,
  });

  function runTest() {
    setErrorCode(null);
    setTestNote(null);
    startTransition(async () => {
      const result = await testMailbox(connection());
      if (!result.ok) return setErrorCode(result.code);
      setFolders(result.folders);
      setTestNote(t("testOk", { count: result.folders.length }));
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setErrorCode(null);
    startTransition(async () => {
      const result = await saveMailbox({
        ...connection(),
        preset: v.preset,
        folder: v.folder,
        maxAgeDays: Number(v.maxAgeDays),
        enabled: v.enabled,
      });
      if (!result.ok) return setErrorCode(result.code);
      set({ password: "" });
      toast.success(t("saved"));
    });
  }

  function disconnect() {
    startTransition(async () => {
      const result = await disconnectMailbox();
      setConfirmOpen(false);
      if (!result.ok) return setErrorCode(result.code);
      toast.success(t("disconnected"));
    });
  }

  const passwordPlaceholder = account && !again ? t("passwordKept") : "";

  // The inputs carry no `name`, so even a submit before the page is ready
  // sends nothing: the password never goes into a URL or a form post.
  return (
    <form
      method="post"
      onSubmit={submit}
      className="space-y-6 rounded-2xl bg-surface-container-low p-6"
    >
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
          placeholder={passwordPlaceholder}
          autoComplete="new-password"
          onChange={(e) => set({ password: e.target.value })}
        />
        <p className="text-xs text-on-surface-variant">
          {again ? t("passwordAgain") : t("passwordHelp")}
        </p>
      </div>

      <FolderField
        folders={folders}
        value={v.folder}
        onChange={(folder) => set({ folder })}
      />

      <div className="space-y-2">
        <Label htmlFor="mailbox-max-age">{t("maxAgeLabel")}</Label>
        <Input
          id="mailbox-max-age"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          value={v.maxAgeDays}
          onChange={(e) => set({ maxAgeDays: e.target.value })}
        />
        <p className="text-xs text-on-surface-variant">{t("maxAgeHelp")}</p>
      </div>

      <div className="flex items-center gap-3">
        <Switch
          id="mailbox-enabled"
          checked={v.enabled}
          onCheckedChange={(enabled) => set({ enabled })}
        />
        <Label htmlFor="mailbox-enabled">{t("enabledLabel")}</Label>
      </div>

      {errorCode && (
        <MailboxError code={errorCode} host={v.host} preset={v.preset} />
      )}
      {testNote && (
        <p role="status" className="text-sm text-primary">
          {testNote}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending}>
          {t("save")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={runTest}
        >
          {t("test")}
        </Button>
        {account && (
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => setConfirmOpen(true)}
          >
            {t("disconnect")}
          </Button>
        )}
      </div>

      <DisconnectDialog
        open={confirmOpen}
        pending={pending}
        onOpenChange={setConfirmOpen}
        onConfirm={disconnect}
      />
    </form>
  );
}
