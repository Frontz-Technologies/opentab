import { getTranslations } from "next-intl/server";
import type { AccountantPackage } from "@opentab/db/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isPackageExpired } from "@/lib/accountant-package";
import { BuildButton } from "./build-button";
import { ShareDialog } from "./share-dialog";

const STATUS_STYLE: Record<string, string> = {
  building: "bg-secondary-container text-on-secondary-container",
  ready: "bg-primary-container/20 text-primary",
  failed: "bg-tertiary-container/20 text-tertiary",
  expired: "bg-surface-container-high text-on-surface-variant",
};

const STATUS_KEY: Record<string, string> = {
  building: "statusBuilding",
  ready: "statusReady",
  failed: "statusFailed",
  expired: "statusExpired",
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

// A ready package past its end date has no download any more, even before
// the daily cleanup has marked it.
function shownStatus(pkg: AccountantPackage, now: Date): string {
  return isPackageExpired(pkg, now) ? "expired" : pkg.status;
}

function StatusBadge({ status, t }: { status: string; t: Translate }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status] ?? ""}`}
    >
      {t(STATUS_KEY[status] ?? "statusFailed")}
    </span>
  );
}

function RowActions({
  pkg,
  status,
  t,
  sharedUntil,
  canShare,
}: {
  pkg: AccountantPackage;
  status: string;
  t: Translate;
  sharedUntil: string | null;
  canShare: boolean;
}) {
  if (status === "expired") {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-xs text-on-surface-variant">
          {t("expiredHint", {
            date: pkg.expiresAt ? pkg.expiresAt.toISOString().slice(0, 10) : "",
          })}
        </p>
        <BuildButton
          period={pkg.period}
          building={false}
          label="retry"
          variant="outline"
        />
      </div>
    );
  }
  if (status === "ready") {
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
  const now = new Date();
  const rows = packages.map((pkg) => ({ pkg, status: shownStatus(pkg, now) }));

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent>
        {packages.length === 0 ? (
          <p className="text-sm text-on-surface-variant">{t("empty")}</p>
        ) : (
          <>
            {/* Phone: one card per build, so the buttons never leave the screen. */}
            <ul
              className="block space-y-3 md:hidden"
              data-testid="accountant-builds-cards"
            >
              {rows.map(({ pkg, status }) => (
                <li
                  key={pkg.id}
                  data-status={status}
                  className="space-y-2 rounded-xl bg-surface-container p-4 text-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 text-on-surface">
                      {formatCreated(pkg.createdAt)}
                    </span>
                    <StatusBadge status={status} t={t} />
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-on-surface-variant">
                    <dt>{t("documents")}</dt>
                    <dd className="text-on-surface">{pkg.entryCount ?? ""}</dd>
                    <dt>{t("missing")}</dt>
                    <dd className="text-on-surface">
                      {pkg.missingCount ?? ""}
                    </dd>
                    <dt>{t("size")}</dt>
                    <dd className="text-on-surface">
                      {formatSize(pkg.fileSize)}
                    </dd>
                  </dl>
                  <RowActions
                    pkg={pkg}
                    status={status}
                    t={t}
                    sharedUntil={liveShares[pkg.id] ?? null}
                    canShare={canShare}
                  />
                </li>
              ))}
            </ul>
            {/* w-0 min-w-full: a scroll box still counts its content's width
                when the layout above sizes itself, which pushed the whole page
                sideways. Width 0 hides that, min-width gives the real width. */}
            <div className="hidden w-0 min-w-full overflow-x-auto md:block">
              <table
                className="w-full text-left text-sm"
                data-testid="accountant-builds"
              >
                <thead className="text-on-surface-variant">
                  <tr>
                    <th className="py-2 pr-4 font-medium">{t("created")}</th>
                    <th className="py-2 pr-4 font-medium">{t("status")}</th>
                    <th className="py-2 pr-4 font-medium">{t("documents")}</th>
                    <th className="py-2 pr-4 font-medium">{t("missing")}</th>
                    <th className="py-2 pr-4 font-medium">{t("size")}</th>
                    <th className="py-2 font-medium" />
                  </tr>
                </thead>
                <tbody className="text-on-surface">
                  {rows.map(({ pkg, status }) => (
                    <tr key={pkg.id} data-status={status}>
                      <td className="py-2 pr-4">
                        {formatCreated(pkg.createdAt)}
                      </td>
                      <td className="py-2 pr-4">
                        <StatusBadge status={status} t={t} />
                      </td>
                      <td className="py-2 pr-4">{pkg.entryCount ?? ""}</td>
                      <td className="py-2 pr-4">{pkg.missingCount ?? ""}</td>
                      <td className="py-2 pr-4">{formatSize(pkg.fileSize)}</td>
                      <td className="py-2">
                        <RowActions
                          pkg={pkg}
                          status={status}
                          t={t}
                          sharedUntil={liveShares[pkg.id] ?? null}
                          canShare={canShare}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
