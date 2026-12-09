import { getTranslations } from "next-intl/server";
import type { AccountantPackage } from "@opentab/db/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  formatFileSize,
  formatUserDateTime,
  type UserFormatPrefs,
} from "@/lib/user-format";
import { BuildButton } from "./build-button";
import { ShareDialog } from "./share-dialog";

const STATUS_STYLE: Record<string, string> = {
  building: "bg-secondary-container text-on-secondary-container",
  ready: "bg-primary-container/20 text-primary",
  failed: "bg-tertiary-container/20 text-tertiary",
};

const STATUS_KEY: Record<string, string> = {
  building: "statusBuilding",
  ready: "statusReady",
  failed: "statusFailed",
};

type Translate = Awaited<ReturnType<typeof getTranslations>>;

function StatusBadge({ pkg, t }: { pkg: AccountantPackage; t: Translate }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[pkg.status] ?? ""}`}
    >
      {t(STATUS_KEY[pkg.status] ?? "statusFailed")}
    </span>
  );
}

function RowActions({
  pkg,
  t,
  sharedUntil,
  canShare,
  format,
}: {
  pkg: AccountantPackage;
  t: Translate;
  sharedUntil: string | null;
  canShare: boolean;
  format: UserFormatPrefs;
}) {
  if (pkg.status === "ready") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <a
          href={`/api/accountant/packages/${pkg.id}/download`}
          className="text-primary hover:underline"
        >
          {t("download")}
        </a>
        {canShare && (
          <ShareDialog
            packageId={pkg.id}
            sharedUntil={sharedUntil}
            format={format}
          />
        )}
      </div>
    );
  }
  if (pkg.status === "failed") {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs text-on-surface-variant">{t("failedHint")}</p>
        <BuildButton
          period={pkg.period}
          building={false}
          label="retry"
          variant="outline"
        />
      </div>
    );
  }
  return null;
}

export async function BuildsList({
  packages,
  liveShares,
  canShare,
  format,
}: {
  packages: AccountantPackage[];
  /** Package id to the end of its live share link (ISO). */
  liveShares: Record<string, string>;
  canShare: boolean;
  format: UserFormatPrefs;
}) {
  const t = await getTranslations("accountant.builds");

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent>
        {packages.length === 0 ? (
          <p className="text-sm text-on-surface-variant">{t("empty")}</p>
        ) : (
          <ul className="space-y-3" data-testid="accountant-builds">
            {packages.map((pkg) => (
              <li
                key={pkg.id}
                data-status={pkg.status}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-surface-container px-4 py-3 text-sm"
              >
                <span className="whitespace-nowrap text-on-surface">
                  {formatUserDateTime(pkg.createdAt, format)}
                </span>
                <StatusBadge pkg={pkg} t={t} />
                <dl className="flex flex-wrap gap-x-4 gap-y-1 text-on-surface-variant">
                  <div className="flex gap-1">
                    <dt>{t("documents")}</dt>
                    <dd className="text-on-surface">{pkg.entryCount ?? ""}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt>{t("missing")}</dt>
                    <dd className="text-on-surface">
                      {pkg.missingCount ?? ""}
                    </dd>
                  </div>
                  <div className="flex gap-1">
                    <dt>{t("size")}</dt>
                    <dd className="text-on-surface">
                      {pkg.fileSize === null
                        ? ""
                        : formatFileSize(pkg.fileSize, format.numberFormat)}
                    </dd>
                  </div>
                </dl>
                <div className="min-w-0 max-w-full md:ml-auto">
                  <RowActions
                    pkg={pkg}
                    t={t}
                    sharedUntil={liveShares[pkg.id] ?? null}
                    canShare={canShare}
                    format={format}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
