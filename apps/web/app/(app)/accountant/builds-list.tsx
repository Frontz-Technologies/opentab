import { getTranslations } from "next-intl/server";
import type { AccountantPackage } from "@opentab/db/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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

function formatSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatCreated(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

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
}: {
  pkg: AccountantPackage;
  t: Translate;
  sharedUntil: string | null;
  canShare: boolean;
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
          <ShareDialog packageId={pkg.id} sharedUntil={sharedUntil} />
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
}: {
  packages: AccountantPackage[];
  /** Package id to the end of its live share link (ISO). */
  liveShares: Record<string, string>;
  canShare: boolean;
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
                  {formatCreated(pkg.createdAt)}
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
                      {formatSize(pkg.fileSize)}
                    </dd>
                  </div>
                </dl>
                <div className="min-w-0 max-w-full md:ml-auto">
                  <RowActions
                    pkg={pkg}
                    t={t}
                    sharedUntil={liveShares[pkg.id] ?? null}
                    canShare={canShare}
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
