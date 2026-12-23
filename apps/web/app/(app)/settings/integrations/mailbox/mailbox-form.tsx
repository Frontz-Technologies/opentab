"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { disconnectMailbox, saveMailbox, testMailbox } from "./actions";
import { ConnectionFields } from "./connection-fields";
import { DisconnectDialog } from "./disconnect-dialog";
import { FolderField, type FolderOption } from "./folder-field";
import {
  destinationChanged,
  initialValues,
  type PresetOption,
  type SavedMailbox,
  type Values,
} from "./form-values";
import { mailboxCodeOf } from "./error-message";
import { MailboxError } from "./mailbox-error";

export type { PresetOption, SavedMailbox };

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
  const [listCut, setListCut] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const set = (patch: Partial<Values>) =>
    setV((prev) => ({ ...prev, ...patch }));
  const again = destinationChanged(account, v);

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
      if (!result.ok) return setErrorCode(mailboxCodeOf(result.error));
      setFolders(result.data.folders);
      setListCut(result.data.truncated);
      setTestNote(
        t(result.data.truncated ? "testCut" : "testOk", {
          count: result.data.folders.length,
        }),
      );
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
        // Only a new mailbox takes this; Pause and Resume own it afterwards.
        enabled: v.enabled,
      });
      if (!result.ok) return setErrorCode(mailboxCodeOf(result.error));
      set({ password: "" });
      toast.success(t("saved"));
    });
  }

  function disconnect() {
    startTransition(async () => {
      const result = await disconnectMailbox();
      setConfirmOpen(false);
      if (!result.ok) return setErrorCode(mailboxCodeOf(result.error));
      toast.success(t("disconnected"));
    });
  }

  // The inputs carry no `name`, so even a submit before the page is ready
  // sends nothing: the password never goes into a URL or a form post.
  return (
    <form
      method="post"
      onSubmit={submit}
      className="space-y-6 rounded-2xl bg-surface-container-low p-6"
    >
      <ConnectionFields
        v={v}
        presets={presets}
        passwordKept={account !== null && !again}
        again={again}
        set={set}
      />

      <FolderField
        folders={folders}
        listCut={listCut}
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

      {!account && (
        <div className="flex items-center gap-3">
          <Switch
            id="mailbox-enabled"
            checked={v.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
          <Label htmlFor="mailbox-enabled">{t("enabledLabel")}</Label>
        </div>
      )}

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
