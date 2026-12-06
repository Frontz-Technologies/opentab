"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  createShareLink,
  revokeShareLink,
  type CreateShareResult,
} from "./share-actions";
import { ShareActivity } from "./share-activity";
import { ShareCreated } from "./share-created";

const EXPIRY_DAYS = [1, 7, 14, 30];
const DOWNLOAD_CHOICES = [1, 3, 5, 10, 20];

type Created = Extract<CreateShareResult, { success: true }>;

/**
 * Creates, replaces and stops the share link of one ready package.
 *
 * The password is shown once, so the dialog protects it: a second click
 * while the request runs is ignored, a click outside or Escape does not
 * close it while a request runs or the password is on screen, and leaving
 * the page asks first. Only the Done button closes it after a create.
 */
export function ShareDialog({
  packageId,
  sharedUntil,
}: {
  packageId: string;
  /** ISO date of the live link's end, or null when there is none. */
  sharedUntil: string | null;
}) {
  const t = useTranslations("accountantShare.dialog");
  const router = useRouter();
  const inFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expiryDays, setExpiryDays] = useState(7);
  const [maxDownloads, setMaxDownloads] = useState(5);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [activityKey, setActivityKey] = useState(0);

  // The password is not stored anywhere else: warn before the tab closes.
  useEffect(() => {
    if (!created) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [created]);

  function onOpenChange(next: boolean) {
    if (!next && (working || created)) return;
    setOpen(next);
    if (next) {
      setError(null);
      setConfirmRevoke(false);
    }
  }

  async function run(action: () => Promise<string | null>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setError(null);
    try {
      setError(await action());
    } catch {
      setError("failed");
    } finally {
      inFlight.current = false;
      setWorking(false);
    }
  }

  const create = () =>
    run(async () => {
      const result = await createShareLink({
        packageId,
        expiryDays,
        maxDownloads,
      });
      if (!result.success) return result.error;
      setCreated(result);
      setActivityKey((k) => k + 1);
      return null;
    });

  const revoke = () =>
    run(async () => {
      const result = await revokeShareLink(packageId);
      setConfirmRevoke(false);
      if (!result.success) return result.error;
      setActivityKey((k) => k + 1);
      router.refresh();
      return null;
    });

  function done() {
    setCreated(null);
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onOpenChange(true)}
        data-testid="share-open"
      >
        {sharedUntil
          ? t("triggerShared", { date: sharedUntil.slice(0, 10) })
          : t("trigger")}
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent showCloseButton={false} className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          {created ? (
            <>
              <ShareCreated packageId={packageId} created={created} />
              <p className="text-xs text-on-surface-variant">{t("doneHint")}</p>
              <Button type="button" onClick={done} data-testid="share-done">
                {t("done")}
              </Button>
            </>
          ) : (
            <div className="flex flex-col gap-4">
              {sharedUntil && (
                <p className="text-sm text-on-surface-variant">
                  {t("replaceWarning", { date: sharedUntil.slice(0, 10) })}
                </p>
              )}
              <label className="flex flex-col gap-1.5 text-sm font-medium text-on-surface">
                {t("expiryLabel")}
                <Select
                  value={String(expiryDays)}
                  onValueChange={(v) => setExpiryDays(Number(v))}
                  disabled={working}
                >
                  <SelectTrigger className="w-full" data-testid="share-expiry">
                    <SelectValue>
                      {t("expiryOption", { days: expiryDays })}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY_DAYS.map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {t("expiryOption", { days: d })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-on-surface">
                {t("downloadsLabel")}
                <Select
                  value={String(maxDownloads)}
                  onValueChange={(v) => setMaxDownloads(Number(v))}
                  disabled={working}
                >
                  <SelectTrigger
                    className="w-full"
                    data-testid="share-max-downloads"
                  >
                    <SelectValue>{maxDownloads}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {DOWNLOAD_CHOICES.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {error && (
                <p role="alert" className="text-sm text-error">
                  {t(`error.${error}`)}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={create}
                  disabled={working}
                  data-testid="share-create"
                >
                  {working
                    ? t("creating")
                    : sharedUntil
                      ? t("createNew")
                      : t("create")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                  disabled={working}
                >
                  {t("cancel")}
                </Button>
                {sharedUntil &&
                  (confirmRevoke ? (
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={revoke}
                      disabled={working}
                      data-testid="share-revoke-confirm"
                    >
                      {t("revokeConfirm")}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={() => setConfirmRevoke(true)}
                      disabled={working}
                      data-testid="share-revoke"
                    >
                      {t("revoke")}
                    </Button>
                  ))}
              </div>
              {sharedUntil && (
                <ShareActivity packageId={packageId} refreshKey={activityKey} />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
