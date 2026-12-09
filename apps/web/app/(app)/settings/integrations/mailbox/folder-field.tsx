"use client";

import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** A folder with this many messages gets the same warning as the Inbox. */
export const BIG_FOLDER_MESSAGES = 500;

export interface FolderOption {
  path: string;
  messages: number | null;
}

interface FolderFieldProps {
  /** Folders from the last test, or null until a test has run. */
  folders: FolderOption[] | null;
  /** The server has more folders than the list holds: type the name. */
  listCut: boolean;
  value: string;
  onChange: (path: string) => void;
}

/** True when reading this folder is likely to pull in unrelated mail. */
export function isBroadFolder(
  value: string,
  folders: FolderOption[] | null,
): boolean {
  if (value.trim().toUpperCase() === "INBOX") return true;
  const count = folders?.find((f) => f.path === value)?.messages;
  return typeof count === "number" && count > BIG_FOLDER_MESSAGES;
}

export function FolderField({
  folders,
  listCut,
  value,
  onChange,
}: FolderFieldProps) {
  const t = useTranslations("settings.mailbox");
  // Until a test fills the list, only the chosen folder is offered. A saved
  // folder missing from the list stays selectable.
  const options = folders ?? [];
  const shown = options.some((f) => f.path === value)
    ? options
    : [{ path: value, messages: null }, ...options];

  return (
    <div className="space-y-2">
      <Label htmlFor="mailbox-folder">{t("folderLabel")}</Label>
      {listCut ? (
        <Input
          id="mailbox-folder"
          value={value}
          maxLength={255}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Select value={value || undefined} onValueChange={onChange}>
          <SelectTrigger id="mailbox-folder" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {shown.map((f) => (
              <SelectItem key={f.path} value={f.path}>
                {f.messages === null
                  ? f.path
                  : t("folderOption", { path: f.path, count: f.messages })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <p className="text-xs text-on-surface-variant">
        {listCut
          ? t("folderListCut")
          : folders
            ? t("folderHint")
            : t("folderHintBeforeTest")}
      </p>
      {isBroadFolder(value, folders) && (
        <p
          role="status"
          className="rounded-xl bg-warning/10 px-4 py-3 text-sm text-warning"
        >
          {t("folderWarning")}
        </p>
      )}
    </div>
  );
}
