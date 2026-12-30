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
};

const REASONS = ["period_overlap", "period_open", "period_not_found"];

/** The close form, the periods, and the dialog that asks before either action. */
export function PeriodList({
  periods,
  dateFormat,
}: {
  periods: Period[];
  dateFormat: UserFormatPrefs["dateFormat"];
}) {
  const t = useTranslations("settingsPeriods");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [startsOn, setStartsOn] = useState("");
  const [endsOn, setEndsOn] = useState("");
  /** What the dialog asks about: a new period to close, or one to reopen. */
  const [asking, setAsking] = useState<"close" | Period | null>(null);

  const day = (iso: string) =>
    formatUserDate(new Date(`${iso}T00:00:00Z`), {
      dateFormat,
      timeZone: "UTC",
    });
  const range = (p: { startsOn: string; endsOn: string }) => ({
    start: day(p.startsOn),
    end: day(p.endsOn),
  });
  const rangeWrong = !!startsOn && !!endsOn && endsOn < startsOn;

  function errorText(error: CapabilityErrorDto) {
    const reason = capabilityReason(error);
    return reason && REASONS.includes(reason)
      ? t(`errors.${reason}`)
      : capabilityErrorMessage(error, tCommon);
  }

  function confirm() {
    const asked = asking;
    if (!asked) return;
    startTransition(async () => {
      const result =
        asked === "close"
          ? await closeFiscalPeriod({ startsOn, endsOn })
          : await reopenFiscalPeriod(asked.id);
      setAsking(null);
      if (!result.ok) {
        toast.error(errorText(result.error));
      } else if (asked === "close") {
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
          setAsking("close");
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
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </label>
        </div>
        {rangeWrong && (
          <p role="alert" className="text-sm text-error">
            {t("errors.period_range")}
          </p>
        )}
        <Button
          type="submit"
          disabled={pending || !startsOn || !endsOn || rangeWrong}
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
                  {period.closed ? t("statusClosed") : t("statusOpen")}
                </p>
              </div>
              {period.closed && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => setAsking(period)}
                >
                  {t("reopen")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open && !pending) setAsking(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          {asking === "close" && (
            <>
              <DialogHeader>
                <DialogTitle>{t("closeTitle")}</DialogTitle>
                <DialogDescription>
                  {t("closeIntro", range({ startsOn, endsOn }))}
                </DialogDescription>
              </DialogHeader>
              <ul className="list-disc space-y-1 pl-5">
                <li>{t("lockedDocuments")}</li>
                <li>{t("lockedNewBills")}</li>
                <li>{t("lockedPayments")}</li>
              </ul>
              <p className="text-on-surface-variant">{t("stillPossible")}</p>
            </>
          )}
          {asking !== null && asking !== "close" && (
            <DialogHeader>
              <DialogTitle>{t("reopenTitle")}</DialogTitle>
              <DialogDescription>
                {t("reopenIntro", range(asking))}
              </DialogDescription>
            </DialogHeader>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => setAsking(null)}
            >
              {tCommon("cancel")}
            </Button>
            <Button disabled={pending} onClick={confirm}>
              {asking === "close" ? t("confirmClose") : t("confirmReopen")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
