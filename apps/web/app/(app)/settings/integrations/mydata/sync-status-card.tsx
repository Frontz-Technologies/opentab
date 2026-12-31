import { getFormatter, getTranslations } from "next-intl/server";
import type { getSyncStatus } from "@/lib/country/providers/gr/integrations/mydata";
import { okHeadlineKey } from "./headline-key";
import { SyncControls } from "./sync-controls";

type SyncStatus = Awaited<ReturnType<typeof getSyncStatus>>;
type DirectionStatus = SyncStatus["directions"][number];
type T = Awaited<ReturnType<typeof getTranslations>>;

const WAITING_KEY = {
  unprocessed_source_record: "waitingUnprocessed",
  open_flag: "waitingFlag",
  received_missing_pdf: "waitingReceivedPdf",
  issued_missing_pdf: "waitingIssuedPdf",
} as const;

const HEADLINE_KEY = {
  never: "headlineNever",
  running: "headlineRunning",
  ok: "headlineNever",
  error: "headlineError",
} as const;

const ERROR_KEY = {
  auth: "errorAuth",
  credentialsRemoved: "errorCredentialsRemoved",
  unreachable: "errorUnreachable",
  endpointChanged: "errorEndpointChanged",
  unreadable: "errorUnreadable",
  generic: "errorGeneric",
} as const;

/** One short phrase per non-zero number. A sandbox run only has "would" numbers. */
function sentences(t: T, d: DirectionStatus): string[] {
  const dir = d.direction === "received" ? "Received" : "Transmitted";
  const parts: [number, string][] = [
    [d.created, `created${dir}`],
    [d.createdCredit, "createdCredit"],
    [d.wouldCreate, `wouldCreate${dir}`],
    [d.linked, "linked"],
    [d.wouldLink, "wouldLink"],
    [d.beforeStart, "beforeStart"],
    [d.ignored, "ignored"],
    [d.needsAttention, "attention"],
    [d.failed, "failed"],
    [d.unreadable, "unreadable"],
  ];
  return parts.filter(([n]) => n > 0).map(([n, key]) => t(key, { count: n }));
}

function DirectionBlock({ t, d }: { t: T; d: DirectionStatus }) {
  const list = sentences(t, d);
  return (
    <div data-testid={`sync-${d.direction}`}>
      <h4 className="text-sm font-semibold text-on-surface">
        {t(d.direction)}
      </h4>
      <p className="text-sm text-on-surface/70">
        {list.length ? list.join(", ") + "." : t("nothingNew")}
      </p>
      {d.unreadableMarks.length > 0 && (
        <p className="text-xs text-on-surface/50 break-all">
          {t("unreadableMarks", { marks: d.unreadableMarks.join(", ") })}
        </p>
      )}
      <p className="text-xs text-on-surface/50">
        {t("total", { count: d.total })}
      </p>
    </div>
  );
}

export async function SyncStatusCard({
  status,
  environment,
  canManage,
  today,
}: {
  status: SyncStatus;
  environment: string;
  canManage: boolean;
  /** Today in the user's time zone, `YYYY-MM-DD`. */
  today: string;
}) {
  const t = await getTranslations("integrations.mydata.sync");
  const format = await getFormatter();
  const sandbox = environment === "sandbox";
  const { phase, pdf } = status;
  const okKey = okHeadlineKey(status.needsReread, canManage);
  const headline =
    phase === "ok" && status.lastSuccessAt
      ? t(okKey, { when: format.relativeTime(status.lastSuccessAt) })
      : t(HEADLINE_KEY[phase]);

  return (
    <section
      aria-labelledby="sync-title"
      className="bg-surface-container rounded-xl p-6 space-y-4"
      data-testid="sync-status"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="sync-title"
          className="font-headline text-lg font-semibold text-on-surface"
        >
          {t("title")}
        </h3>
        <span className="text-xs text-on-surface/60">
          {sandbox ? t("sandboxBadge") : t("productionBadge")}
        </span>
      </div>
      {sandbox && (
        <p className="rounded-lg bg-warning/15 text-warning p-3 text-sm">
          {t("sandboxBanner")}
        </p>
      )}
      <p className="text-on-surface" data-testid="sync-headline">
        {headline}
      </p>
      <p className="text-xs text-on-surface/50">
        {t("startDate", {
          date: format.dateTime(new Date(`${status.startDate}T00:00:00Z`), {
            dateStyle: "medium",
            timeZone: "UTC",
          }),
        })}
      </p>
      {status.error && (
        <div
          role="alert"
          className="rounded-lg bg-error/10 text-error p-3 text-sm space-y-1"
        >
          <p className="font-semibold">{t("errorTitle")}</p>
          <p>{t(ERROR_KEY[status.error.group])}</p>
          {status.error.aadeNumbers && (
            <p className="text-xs">
              {t("errorAadeNumbers", { numbers: status.error.aadeNumbers })}
            </p>
          )}
          {status.error.details && (
            <p className="text-xs">
              {t("errorDetails", { code: status.error.details })}
            </p>
          )}
        </div>
      )}
      {status.moreHistory && (
        <p className="text-sm text-on-surface/70">{t("moreHistory")}</p>
      )}
      {status.directions.length > 0 && (
        <div className="space-y-3">
          <h4 className="text-sm font-semibold text-on-surface">
            {t("lastRunTitle")}
          </h4>
          <p className="text-xs text-on-surface/50">{t("lastRunHelp")}</p>
          {status.directions.map((d) => (
            <DirectionBlock key={d.direction} t={t} d={d} />
          ))}
        </div>
      )}
      <div data-testid="sync-waiting">
        <h4 className="text-sm font-semibold text-on-surface">
          {t("waitingTitle")}
        </h4>
        {status.waiting.length === 0 ? (
          <p className="text-sm text-on-surface/70">{t("waitingNone")}</p>
        ) : (
          <ul className="text-sm text-on-surface/70 list-disc pl-5">
            {status.waiting.map((w) => (
              <li key={w.kind}>{t(WAITING_KEY[w.kind], { count: w.count })}</li>
            ))}
          </ul>
        )}
      </div>
      {pdf.withLink > 0 && (
        <div data-testid="sync-pdf">
          <h4 className="text-sm font-semibold text-on-surface">
            {t("pdfTitle")}
          </h4>
          <p className="text-sm text-on-surface/70">
            {t("pdfSummary", {
              fetched: pdf.fetched,
              total: pdf.withLink,
              pending: pdf.pending,
              unavailable: sum(pdf.unavailable) + sum(pdf.blocked),
              failed: pdf.failed,
            })}
          </p>
          <p className="text-xs text-on-surface/50">{t("pdfHelp")}</p>
        </div>
      )}
      {canManage && <SyncControls startDate={status.startDate} today={today} />}
    </section>
  );
}

function sum(m: Record<string, number>): number {
  return Object.values(m).reduce((a, b) => a + b, 0);
}
