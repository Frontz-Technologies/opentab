"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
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
import type { CapabilityErrorDto } from "@/lib/capabilities";
import {
  confirmMarkImportedPaid,
  previewMarkImportedPaid,
} from "./sync-actions";

interface Props {
  /** Today in the user's time zone, `YYYY-MM-DD`: the latest cutoff allowed. */
  today: string;
  currency: string;
}

interface Preview {
  date: string;
  count: number;
  total: string;
  oldest: string | null;
  newest: string | null;
  fingerprint?: string;
}

const ERROR_KEY = {
  no_credentials: "noCredentials",
  invalid_date: "invalidDate",
} as const;

/** Preview, then confirm, marking imported unpaid sales invoices as paid. */
export function MarkPaidPanel({ today, currency }: Props) {
  const t = useTranslations("integrations.mydata.markPaid");
  const tCommon = useTranslations("common");
  /** `null`: the call did not arrive. */
  const errorText = (error: CapabilityErrorDto | null) => {
    if (!error) return t("failed");
    const reason = capabilityReason(error) ?? "";
    return reason in ERROR_KEY
      ? t(ERROR_KEY[reason as keyof typeof ERROR_KEY])
      : capabilityErrorMessage(error, tCommon);
  };
  const format = useFormatter();
  const [pending, startTransition] = useTransition();
  const [date, setDate] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const money = (total: string) =>
    format.number(Number(total), { style: "currency", currency });
  const day = (d: string) =>
    format.dateTime(new Date(`${d}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const valid = date !== "" && date <= today;

  function showPreview() {
    setMessage(null);
    startTransition(async () => {
      const result = await previewMarkImportedPaid(date).catch(() => null);
      if (!result?.ok) {
        setMessage(errorText(result?.error ?? null));
      } else if (result.data.count === 0) {
        setPreview(null);
        setMessage(t("nothing"));
      } else {
        setPreview({ date, ...result.data });
      }
    });
  }

  function confirm() {
    if (!preview) return;
    const { date: cutoff, count, total, fingerprint } = preview;
    startTransition(async () => {
      const result = await confirmMarkImportedPaid({
        date: cutoff,
        count,
        total,
        fingerprint,
      }).catch(() => null);
      setConfirming(false);
      const outcome = result?.ok ? result.data : null;
      if (outcome?.kind === "done") {
        setPreview(null);
        setMessage(null);
        toast.success(t("done", { count: outcome.count }));
        return;
      }
      setMessage(
        !result?.ok
          ? errorText(result?.error ?? null)
          : t(
              outcome?.kind === "changed"
                ? "changed"
                : outcome?.kind === "period_closed"
                  ? "periodClosed"
                  : "nothing",
            ),
      );
      // Show the numbers as they are now, never mark what was not previewed.
      setPreview(
        outcome?.kind === "changed"
          ? { date: cutoff, ...outcome.preview }
          : null,
      );
    });
  }

  return (
    <section
      aria-labelledby="mark-paid-title"
      className="bg-surface-container rounded-xl p-6 space-y-4"
      data-testid="mark-paid"
    >
      <h3
        id="mark-paid-title"
        className="font-headline text-lg font-semibold text-on-surface"
      >
        {t("title")}
      </h3>
      <p className="text-sm text-on-surface/70">{t("help")}</p>
      <div className="space-y-2">
        <Label htmlFor="mark-paid-date">{t("dateLabel")}</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="mark-paid-date"
            type="date"
            className="w-48"
            max={today}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setPreview(null);
              setMessage(null);
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={pending || !valid}
            onClick={showPreview}
          >
            {t("preview")}
          </Button>
        </div>
      </div>
      {message && (
        <p role="status" className="text-sm text-warning">
          {message}
        </p>
      )}
      {preview && (
        <div className="space-y-2" data-testid="mark-paid-preview">
          <p className="text-sm text-on-surface">
            {t("previewResult", {
              count: preview.count,
              total: money(preview.total),
            })}
          </p>
          {preview.oldest && preview.newest && (
            <p className="text-xs text-on-surface/60">
              {t("range", {
                from: day(preview.oldest),
                to: day(preview.newest),
              })}
            </p>
          )}
          <Button
            type="button"
            disabled={pending}
            onClick={() => setConfirming(true)}
          >
            {t("markButton", { count: preview.count })}
          </Button>
        </div>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("confirmTitle")}</DialogTitle>
            <DialogDescription>
              {preview &&
                t("confirmBody", {
                  count: preview.count,
                  total: money(preview.total),
                  date: format.dateTime(new Date(`${preview.date}T00:00:00Z`), {
                    dateStyle: "medium",
                    timeZone: "UTC",
                  }),
                })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
            <Button disabled={pending} onClick={confirm}>
              {t("confirmAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
