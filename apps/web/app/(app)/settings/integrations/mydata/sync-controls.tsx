"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  capabilityErrorMessage,
  capabilityReason,
} from "@/components/forms/capability-error";
import type { CapabilityResult } from "@/lib/capabilities";
import { rescan, saveStartDate, syncNow } from "./sync-actions";

const EARLIEST = "2021-01-01";

interface Props {
  /** Saved start date, `YYYY-MM-DD`. */
  startDate: string;
  /** Today in the user's time zone, `YYYY-MM-DD`: the latest date accepted. */
  today: string;
}

/** Sync now, Check history again and the start date. Owner and admin only. */
export function SyncControls({ startDate, today }: Props) {
  const t = useTranslations("integrations.mydata.sync");
  const tCommon = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const [date, setDate] = useState(startDate);
  const [confirmRescan, setConfirmRescan] = useState(false);

  const valid = date >= EARLIEST && date <= today;
  const warning =
    date === startDate || !valid
      ? null
      : date < startDate
        ? t("startDateEarlier")
        : t("startDateLater");

  function run(action: () => Promise<CapabilityResult<unknown>>, done: string) {
    startTransition(async () => {
      // A call that does not arrive throws: say so, never stay silent.
      const result = await action().catch(() => null);
      if (!result) toast.error(t("actionBusy"));
      else if (result.ok) toast.success(done);
      else {
        const reason = capabilityReason(result.error) ?? "";
        toast.error(
          reason in ERROR_KEY
            ? t(ERROR_KEY[reason as keyof typeof ERROR_KEY])
            : capabilityErrorMessage(result.error, tCommon),
        );
      }
    });
  }

  return (
    <div className="space-y-4" data-testid="sync-controls">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={pending}
          className="h-auto max-w-full whitespace-normal"
          onClick={() => run(syncNow, t("syncNowQueued"))}
        >
          {t("syncNow")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          className="h-auto max-w-full whitespace-normal"
          onClick={() => setConfirmRescan(true)}
        >
          {t("rescan")}
        </Button>
      </div>

      <div className="space-y-2">
        <Label htmlFor="sync-start-date">{t("startDateLabel")}</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="sync-start-date"
            type="date"
            className="w-48"
            min={EARLIEST}
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-invalid={valid ? undefined : true}
          />
          <Button
            type="button"
            variant="outline"
            disabled={pending || !valid || date === startDate}
            className="h-auto max-w-full whitespace-normal"
            onClick={() => run(() => saveStartDate(date), t("startDateSaved"))}
          >
            {t("startDateSave")}
          </Button>
        </div>
        {!valid && (
          <p className="text-xs text-error">{t("startDateInvalid")}</p>
        )}
        {warning && (
          <p className="text-sm text-warning" role="status">
            {warning}
          </p>
        )}
        <p className="text-xs text-on-surface/50">{t("startDateHelp")}</p>
        <p className="text-xs text-on-surface/50">
          {t("startDateTakesEffect")}
        </p>
      </div>

      <Dialog open={confirmRescan} onOpenChange={setConfirmRescan}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("rescanTitle")}</DialogTitle>
            <DialogDescription>{t("rescanBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRescan(false)}>
              {t("cancel")}
            </Button>
            <Button
              disabled={pending}
              onClick={() => {
                setConfirmRescan(false);
                run(rescan, t("rescanQueued"));
              }}
            >
              {t("rescanConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const ERROR_KEY = {
  no_credentials: "actionNoCredentials",
  login_unreadable: "actionLoginUnreadable",
  login_undecryptable: "actionLoginUndecryptable",
  invalid_date: "startDateInvalid",
  busy: "actionBusy",
  running: "actionRunning",
  unavailable: "actionUnavailable",
} as const;
