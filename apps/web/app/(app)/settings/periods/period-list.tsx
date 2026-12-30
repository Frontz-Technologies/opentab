"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  capabilityErrorMessage,
  capabilityReason,
} from "@/components/forms/capability-error";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { CapabilityErrorDto } from "@/lib/capabilities";
import { formatUserDate, type UserFormatPrefs } from "@/lib/user-format";
import { closeFiscalPeriod, reopenFiscalPeriod } from "./actions";

type Period = {
  id: string;
  startsOn: string;
  endsOn: string;
  closed: boolean;
  reopenedAt: string | null;
  reopenedBy: string | null;
};

/** What the dialog asks about: new dates to close, or a period to reopen. */
type Asked =
  | { kind: "close"; startsOn: string; endsOn: string }
  | { kind: "reopen"; period: Period };

const REASONS = [
  "period_overlap",
  "period_open",
  "period_not_found",
  "period_future",
];

/** The close form, the periods, and the dialog that asks before either action. */
export function PeriodList({
  periods,
  dateFormat,
  timeZone,
  today,
}: {
  periods: Period[];
  dateFormat: UserFormatPrefs["dateFormat"];
  timeZone: string;
  /** YYYY-MM-DD in the organisation's time zone: the last day that can be closed. */
  today: string;
}) {
  const t = useTranslations("settingsPeriods");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  // `asked` stays set while the dialog fades out, so its texts do not change.
  const [asked, setAsked] = useState<Asked | null>(null);
  const [open, setOpen] = useState(false);

  const day = (iso: string) =>
    formatUserDate(new Date(`${iso}T00:00:00Z`), {
      dateFormat,
      timeZone: "UTC",
    });
  const range = (p: { startsOn: string; endsOn: string }) => ({
    start: day(p.startsOn),
    end: day(p.endsOn),
  });
  const rangeError =
    endsOn && endsOn > today
      ? "period_future"
      : startsOn && endsOn && endsOn < startsOn
        ? "period_range"
        : null;

  function ask(next: Asked) {
    setAsked(next);
    setOpen(true);
  }

  function errorText(error: CapabilityErrorDto) {
    const reason = capabilityReason(error);
    return reason && REASONS.includes(reason)
      ? t(`errors.${reason}`)
      : capabilityErrorMessage(error, tCommon);
  }

  function confirm() {
    if (!asked) return;
    startTransition(async () => {
      const result =
        asked.kind === "close"
          ? await closeFiscalPeriod({
              startsOn: asked.startsOn,
              endsOn: asked.endsOn,
            })
          : await reopenFiscalPeriod(asked.period.id);
      setOpen(false);
      if (!result.ok) {
        toast.error(errorText(result.error));
      } else if (asked.kind === "close") {
        toast.success(t("closedToast"));
        setStartsOn("");
        setEndsOn("");
      } else {
        toast.success(t("reopenedToast"));
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-8">
      <form
        className="bg-surface-container-low rounded-2xl p-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          ask({ kind: "close", startsOn, endsOn });
        }}
      >
        <h2 className="font-headline text-lg font-semibold text-on-surface">
          {t("closeSection")}
        </h2>
        <div className="flex flex-col gap-4 sm:flex-row">
          <label className="flex-1 text-sm font-label text-on-surface">
            {t("startsOn")}
            <Input
              type="date"
              required
              className="mt-1"
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </label>
          <label className="flex-1 text-sm font-label text-on-surface">
            {t("endsOn")}
            <Input
              type="date"
              required
              className="mt-1"
              max={today}
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </label>
        </div>
        {rangeError && (
          <p role="alert" className="text-sm text-error">
            {t(`errors.${rangeError}`)}
          </p>
        )}
        <Button
          type="submit"
          disabled={pending || !startsOn || !endsOn || !!rangeError}
        >
          {t("close")}
        </Button>
      </form>

      {periods.length === 0 ? (
        <p className="text-sm text-on-surface-variant">{t("empty")}</p>
      ) : (
        <ul className="space-y-3">
          {periods.map((period) => (
            <li
              key={period.id}
              className="flex items-center gap-4 p-5 rounded-xl bg-surface-container"
            >
              <div className="flex-1 min-w-0">
                <p className="font-label text-sm font-semibold text-on-surface">
                  {t("range", range(period))}
                </p>
                <p className="text-xs text-on-surface-variant">
                  {period.closed
                    ? t("statusClosed")
                    : period.reopenedAt
                      ? t(
                          period.reopenedBy
                            ? "statusReopenedBy"
                            : "statusReopenedOn",
                          {
                            name: period.reopenedBy ?? "",
                            date: formatUserDate(new Date(period.reopenedAt), {
                              dateFormat,
                              timeZone,
                            }),
                          },
                        )
                      : t("statusOpen")}
                </p>
              </div>
              {period.closed && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => ask({ kind: "reopen", period })}
                >
                  {t("reopen")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        asked={asked}
        open={open}
        pending={pending}
        range={range}
        onCancel={() => setOpen(false)}
        onConfirm={confirm}
      />
    </div>
  );
}

/** The in-app question before a close or a reopen. */
function ConfirmDialog({
  asked,
  open,
  pending,
  range,
  onCancel,
  onConfirm,
}: {
  asked: Asked | null;
  open: boolean;
  pending: boolean;
  range: (p: { startsOn: string; endsOn: string }) => {
    start: string;
    end: string;
  };
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("settingsPeriods");
  const tCommon = useTranslations("common");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent showCloseButton={false}>
        {asked?.kind === "close" && (
          <>
            <DialogHeader>
              <DialogTitle>{t("closeTitle")}</DialogTitle>
              <DialogDescription>
                {t("closeIntro", range(asked))}
              </DialogDescription>
            </DialogHeader>
            <ul className="list-disc space-y-1 pl-5">
              <li>{t("lockedDocuments")}</li>
              <li>{t("lockedPayments")}</li>
            </ul>
            <p className="text-on-surface-variant">{t("stillPossible")}</p>
          </>
        )}
        {asked?.kind === "reopen" && (
          <DialogHeader>
            <DialogTitle>{t("reopenTitle")}</DialogTitle>
            <DialogDescription>
              {t("reopenIntro", range(asked.period))}
            </DialogDescription>
          </DialogHeader>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>
            {tCommon("cancel")}
          </Button>
          <Button disabled={pending} onClick={onConfirm}>
            {asked?.kind === "close" ? t("confirmClose") : t("confirmReopen")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
