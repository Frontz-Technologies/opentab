"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { capabilityReason } from "@/components/forms/capability-error";
import { startBuild } from "./actions";

interface BuildButtonProps {
  period: string;
  /** True while a build for this month is running. */
  building: boolean;
  label?: "button" | "retry";
  variant?: "default" | "outline";
}

export function BuildButton({
  period,
  building,
  label = "button",
  variant = "default",
}: BuildButtonProps) {
  const t = useTranslations("accountant");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const onClick = () => {
    setError(null);
    startTransition(async () => {
      const result = await startBuild(period);
      if (!result.ok) {
        setError(
          capabilityReason(result.error) === "future_period"
            ? t("build.futurePeriod")
            : result.error.code === "forbidden"
              ? tCommon("noPermission")
              : t("build.failedToStart"),
        );
      }
      router.refresh();
    });
  };

  const busy = pending || building;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button
        type="button"
        variant={variant}
        onClick={onClick}
        disabled={busy}
        data-testid="accountant-build"
      >
        {busy
          ? t("build.building")
          : label === "retry"
            ? t("builds.retry")
            : t("build.button")}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
    </div>
  );
}
