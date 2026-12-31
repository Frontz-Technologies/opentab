"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  capabilityErrorMessage,
  capabilityReason,
} from "@/components/forms/capability-error";
import {
  credentialTestError,
  fieldErrorsOf,
} from "@/components/forms/credential-errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  saveMyDataCredentials,
  testMyDataConnection,
  deleteMyDataCredentials,
} from "./actions";

interface CredentialStatus {
  id: string;
  aadeUserId: string;
  environment: string;
  isActive: boolean;
  lastValidatedAt: Date | string | null;
  /** Anything but "readable": the stored login does not work. */
  login?: "readable" | "unreadable" | "undecryptable";
}

interface MyDataSettingsFormProps {
  /** The stored credential, active or not. */
  credentials: CredentialStatus | null;
  /** The integration is on (active credential); Test and sync need it. Defaults to a stored credential. */
  enabled?: boolean;
  /** Start date already saved for the organisation, offered again when reconnecting. */
  savedStartDate?: string;
  /** Direct submission is on: sending also sends documents to AADE. */
  sendingOn?: boolean;
  /** Today in the user's time zone, `YYYY-MM-DD`: the latest start date. */
  today: string;
}

export function MyDataSettingsForm({
  credentials,
  enabled = credentials !== null,
  savedStartDate,
  sendingOn = false,
  today,
}: MyDataSettingsFormProps) {
  const t = useTranslations("integrations.mydata");
  const tCommon = useTranslations("integrations.common");
  const tPermission = useTranslations("common");
  const tSync = useTranslations("integrations.mydata.sync");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [testResult, setTestResult] = useState<{
    success: boolean;
    error?: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [environment, setEnvironment] = useState<string>(
    credentials?.environment ?? "sandbox",
  );
  const [aadeUserId, setAadeUserId] = useState(credentials?.aadeUserId ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A new environment or user id starts a fresh sync: say so before saving.
  const startsFresh =
    !!credentials &&
    (environment !== credentials.environment ||
      aadeUserId.trim() !== credentials.aadeUserId);

  function handleSubmit(formData: FormData) {
    startTransition(async () => {
      setTestResult(null);
      setFieldErrors({});
      const result = await saveMyDataCredentials(formData);
      // Call toast directly: revalidatePath re-renders and can cancel a
      // useEffect-based toast before it runs.
      if (result.ok) {
        toast.success(t("saveSuccess"));
      } else if (result.error.code === "invalid_input") {
        const errors =
          capabilityReason(result.error) === "start_date_invalid"
            ? { startDate: [tSync("refused.invalid_date")] }
            : fieldErrorsOf(result.error);
        setFieldErrors(errors);
        toast.error(Object.values(errors).flat().join(". ") || t("saveFailed"));
      } else {
        toast.error(capabilityErrorMessage(result.error, tPermission));
      }
    });
  }

  function handleTest() {
    startTransition(async () => {
      const raw = await testMyDataConnection();
      if (raw.ok) {
        setTestResult({ success: true });
        toast.success(t("testSuccess"));
        // The page shows the time of the last good test.
        router.refresh();
        return;
      }
      const own = credentialTestError(raw.error);
      const error = own
        ? tCommon(own.key, own.values)
        : capabilityErrorMessage(raw.error, tPermission);
      setTestResult({ success: false, error });
      toast.error(
        raw.error.code === "forbidden" ? error : t("testFailed", { error }),
      );
    });
  }

  function handleDelete() {
    setConfirmDelete(false);
    startTransition(async () => {
      const result = await deleteMyDataCredentials();
      if (result.ok) toast.success(t("deleteSuccess"));
      else toast.error(capabilityErrorMessage(result.error, tPermission));
    });
  }

  // Derived badge state: red if no credentials, amber if last test failed,
  // emerald if last test (or a save) succeeded.
  const badgeState: "connected" | "failing" | "notConnected" = !enabled
    ? "notConnected"
    : (testResult && !testResult.success) ||
        (credentials?.login ?? "readable") !== "readable"
      ? "failing"
      : "connected";

  return (
    <div className="space-y-6">
      {/* Connection Status */}
      <div className="bg-surface-container rounded-xl p-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-headline text-lg font-semibold text-on-surface">
              {t("connectionStatus")}
            </h3>
            {credentials?.lastValidatedAt && (
              <p className="text-on-surface/50 text-xs mt-1">
                {t("lastValidated")}:{" "}
                {new Date(credentials.lastValidatedAt).toLocaleDateString()}
              </p>
            )}
          </div>
          <Badge
            className={
              badgeState === "connected"
                ? "bg-primary text-on-primary"
                : badgeState === "failing"
                  ? "bg-warning/15 text-warning"
                  : "bg-tertiary-container/20 text-tertiary"
            }
            variant="outline"
          >
            {badgeState === "connected"
              ? t("connected")
              : badgeState === "failing"
                ? t("connectionFailing")
                : t("notConnected")}
          </Badge>
        </div>
      </div>

      {/* Credentials Form */}
      <form
        action={handleSubmit}
        className="bg-surface-container rounded-xl p-6 space-y-4"
      >
        <h3 className="font-headline text-lg font-semibold text-on-surface mb-4">
          {t("credentials")}
        </h3>

        <div className="space-y-2">
          <Label htmlFor="aadeUserId">{t("aadeUserId")}</Label>
          <Input
            id="aadeUserId"
            name="aadeUserId"
            value={aadeUserId}
            onChange={(e) => setAadeUserId(e.target.value)}
            placeholder={t("aadeUserIdPlaceholder")}
            required
            aria-invalid={fieldErrors.aadeUserId ? true : undefined}
          />
          {fieldErrors.aadeUserId && (
            <p className="text-xs text-error">
              {fieldErrors.aadeUserId.join(". ")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="subscriptionKey">{t("subscriptionKey")}</Label>
          <Input
            id="subscriptionKey"
            name="subscriptionKey"
            type="password"
            placeholder={
              credentials
                ? t("subscriptionKeyExisting")
                : t("subscriptionKeyPlaceholder")
            }
            required={!credentials}
            aria-invalid={fieldErrors.subscriptionKey ? true : undefined}
          />
          {fieldErrors.subscriptionKey && (
            <p className="text-xs text-error">
              {fieldErrors.subscriptionKey.join(". ")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="environment">{t("environment")}</Label>
          <Select value={environment} onValueChange={(v) => setEnvironment(v)}>
            <SelectTrigger id="environment" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="sandbox">{t("sandbox")}</SelectItem>
              <SelectItem value="production">{t("production")}</SelectItem>
            </SelectContent>
          </Select>
          <input type="hidden" name="environment" value={environment} />
          <p className="text-on-surface/50 text-xs">{t("environmentHelp")}</p>
        </div>

        {!enabled && (
          <div className="space-y-2">
            <Label htmlFor="startDate">{tSync("startDateLabel")}</Label>
            <Input
              id="startDate"
              name="startDate"
              type="date"
              className="w-48"
              min="2021-01-01"
              max={today}
              defaultValue={savedStartDate ?? `${today.slice(0, 4)}-01-01`}
              required
              aria-invalid={fieldErrors.startDate ? true : undefined}
            />
            {fieldErrors.startDate && (
              <p className="text-xs text-error">
                {fieldErrors.startDate.join(". ")}
              </p>
            )}
            <p className="text-on-surface/50 text-xs">
              {tSync("startDateFirst")}
            </p>
          </div>
        )}

        {startsFresh && (
          <p className="text-sm text-warning" role="status">
            {tSync("switchWarning")}
          </p>
        )}

        {testResult && (
          <div
            className={`rounded-lg p-3 text-sm ${
              testResult.success
                ? "bg-primary-container/15 text-primary"
                : "bg-error/10 text-error"
            }`}
          >
            {testResult.success
              ? t("testSuccess")
              : t("testFailed", { error: testResult.error ?? "Unknown error" })}
          </div>
        )}

        <p className="text-on-surface/50 text-xs pt-2">
          {tCommon("decryptNotice")}
        </p>

        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            type="submit"
            disabled={isPending}
            className="h-auto max-w-full whitespace-normal"
          >
            {t("save")}
          </Button>
          {enabled && (
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              disabled={isPending}
            >
              {t("testConnection")}
            </Button>
          )}
          {credentials && (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmDelete(true)}
                disabled={isPending}
                className="text-tertiary hover:text-tertiary/80"
              >
                {t("deleteCredentials")}
              </Button>
            </>
          )}
        </div>
      </form>

      {/* Info Card */}
      <div className="bg-surface-container rounded-xl p-6">
        <h3 className="font-headline text-lg font-semibold text-on-surface mb-2">
          {t("aboutTitle")}
        </h3>
        <p className="text-on-surface/60 text-sm">
          {t("aboutDescription")}
          {sendingOn && ` ${t("aboutSendsOn")}`}
        </p>
        <a
          href="https://www.aade.gr/mydatapi"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block mt-3 text-sm text-primary hover:text-primary/80 transition-colors"
        >
          {t("aadePortalLink")} &rarr;
        </a>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSync("deleteTitle")}</DialogTitle>
            <DialogDescription>{tSync("deleteBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              {tSync("cancel")}
            </Button>
            <Button onClick={handleDelete} disabled={isPending}>
              {tSync("deleteAction")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
