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

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
      </CardHeader>
      <CardContent>
        {packages.length === 0 ? (
          <p className="text-sm text-on-surface-variant">{t("empty")}</p>
        ) : (
          // w-0 min-w-full: a scroll box still counts its content's width
          // when the layout above sizes itself, which pushed the whole page
          // sideways. Width 0 hides that, min-width gives the real width.
          <div className="w-0 min-w-full overflow-x-auto">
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
                {packages.map((pkg) => {
                  // A ready package past its end date has no download any
                  // more, even before the daily cleanup has marked it.
                  const expired = isPackageExpired(pkg, now);
                  const status = expired ? "expired" : pkg.status;
                  return (
                    <tr key={pkg.id} data-status={status}>
                      <td className="py-2 pr-4">
                        {formatCreated(pkg.createdAt)}
                      </td>
                      <td className="py-2 pr-4">
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[status] ?? ""}`}
                        >
                          {t(STATUS_KEY[status] ?? "statusFailed")}
                        </span>
                      </td>
                      <td className="py-2 pr-4">{pkg.entryCount ?? ""}</td>
                      <td className="py-2 pr-4">{pkg.missingCount ?? ""}</td>
                      <td className="py-2 pr-4">{formatSize(pkg.fileSize)}</td>
                      <td className="py-2">
                        {expired && (
                          <div className="flex flex-col gap-1">
                            <p className="text-xs text-on-surface-variant">
                              {t("expiredHint", {
                                date: pkg.expiresAt
                                  ? pkg.expiresAt.toISOString().slice(0, 10)
                                  : "",
                              })}
                            </p>
                            <BuildButton
                              period={pkg.period}
                              building={false}
                              label="retry"
                              variant="outline"
                            />
                          </div>
                        )}
                        {status === "ready" && (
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
                                sharedUntil={liveShares[pkg.id] ?? null}
                              />
                            )}
                          </div>
                        )}
                        {pkg.status === "failed" && (
                          <div className="flex flex-col gap-1">
                            <p className="text-xs text-on-surface-variant">
                              {t("failedHint")}
                            </p>
                            <BuildButton
                              period={pkg.period}
                              building={false}
                              label="retry"
                              variant="outline"
                            />
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
