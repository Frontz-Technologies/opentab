import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { inboxItems, INBOX_ITEM_PDF_STATE as STATE } from "@opentab/db/schema";
import type { SystemJobContext } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { safeFetch, UnsafeAddressError } from "@/lib/net-safety";
import { inOrg, pdfDue } from "@/lib/tenancy";
import { fetchDocumentPdf, type AttachSource } from "./fetch-document";
import { HostPacer } from "./host-pacing";
import { checkPdfUrl } from "./url-policy";

const log = createLogger("document-fetch");

const SWEEP_LIMITS = {
  requests: 40,
  perOrg: 10,
  perHost: 20,
  durationMs: 4 * 60 * 1000,
  scan: 500,
  scanPerOrg: 100,
} as const;
const HOST_PAUSE_MS = 60 * 60 * 1000;

export interface SweepDeps {
  attach: AttachSource;
  fetchImpl?: typeof safeFetch;
  pacer?: HostPacer;
  now?: () => number;
}

export interface SweepResult {
  considered: number;
  requests: number;
  states: Record<string, number>;
  skippedHosts: string[];
  /** Organisations whose due documents could not be read. */
  failed: number;
}

type SweepContext = Pick<SystemJobContext, "system" | "forEachOrg">;

interface Candidate {
  id: string;
  orgId: string;
  link: string;
}

/** One organisation's due documents, oldest first; a blank or non-text link is never due. */
function dueInOrg(db: Db, orgId: string, now: Date) {
  const link = sql<string>`${inboxItems.rawPayloadJson}->>'downloadingInvoiceUrl'`;
  const waiting =
    sql`coalesce(${inboxItems.pdfNextAttemptAt}, ${inboxItems.createdAt})`.mapWith(
      inboxItems.createdAt,
    );
  return db
    .select({ id: inboxItems.id, link, waiting })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        pdfDue(now),
        sql`jsonb_typeof(${inboxItems.rawPayloadJson}->'downloadingInvoiceUrl') = 'string'`,
        // Blank the way `trim()` sees it: the database does not count the
        // no-break space or the byte order mark as space.
        sql`${link} ~ '[^[:space:]\\u00a0\\ufeff]'`,
      ),
    )
    .orderBy(asc(waiting), asc(inboxItems.id))
    .limit(SWEEP_LIMITS.scanPerOrg);
}

/**
 * Documents due now, organisations taking turns, capped per org (scanPerOrg) and
 * in all (scan), so one backlog cannot hide the others.
 */
async function dueDocuments(
  { system, forEachOrg }: SweepContext,
  now: Date,
): Promise<{ turns: Candidate[]; failed: number }> {
  const rows: (Candidate & { rank: number; waiting: Date })[] = [];
  const { failed } = await forEachOrg(
    await system.orgsWithDuePdfs(now),
    async (orgId, scoped) => {
      const due = await scoped((db) => dueInOrg(db, orgId, now));
      rows.push(...due.map((d, rank) => ({ ...d, orgId, rank })));
    },
  );
  rows.sort(
    (a, b) => a.rank - b.rank || a.waiting.getTime() - b.waiting.getTime(),
  );

  const byOrg = new Map<string, Candidate[]>();
  for (const r of rows.slice(0, SWEEP_LIMITS.scan)) {
    const list = byOrg.get(r.orgId) ?? [];
    list.push(r);
    byOrg.set(r.orgId, list);
  }
  const turns: Candidate[] = [];
  const longest = Math.max(0, ...[...byOrg.values()].map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of byOrg.values()) if (list[i]) turns.push(list[i]);
  }
  return { turns, failed: failed.length };
}

/**
 * Moves a waiting document out by an hour, without counting an attempt. Only
 * still waiting and due; attached, failed, skipped or claimed stay.
 */
async function pauseDocument(c: Candidate): Promise<void> {
  const now = new Date();
  await inOrg({ orgId: c.orgId }, (db) =>
    db
      .update(inboxItems)
      .set({
        pdfState: STATE.PENDING,
        pdfNextAttemptAt: new Date(now.getTime() + HOST_PAUSE_MS),
      })
      .where(
        and(
          eq(inboxItems.id, c.id),
          eq(inboxItems.orgId, c.orgId),
          pdfDue(now),
        ),
      ),
  );
}

/** Fetches one document and tallies its state; a throw is logged and counted, never raised. */
async function fetchOne(
  c: Candidate,
  attach: AttachSource,
  guarded: typeof safeFetch,
  result: SweepResult,
): Promise<void> {
  try {
    const state = await fetchDocumentPdf(c.orgId, c.id, attach, guarded);
    result.states[state] = (result.states[state] ?? 0) + 1;
  } catch (err) {
    result.states.error = (result.states.error ?? 0) + 1;
    log.error("document pdf failed", {
      orgId: c.orgId,
      documentId: c.id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * One pass over due documents; safe to rerun after a half-finished pass.
 * Documents of one organisation with the same link share one request.
 */
export async function runDocumentFetchSweep(
  jobs: SweepContext,
  deps: SweepDeps,
): Promise<SweepResult> {
  const real = deps.fetchImpl ?? safeFetch;
  const pacer = deps.pacer ?? new HostPacer();
  const now = deps.now ?? Date.now;
  const started = now();
  const result: SweepResult = {
    considered: 0,
    requests: 0,
    states: {},
    skippedHosts: [],
    failed: 0,
  };
  const perHost = new Map<string, number>();
  const shared = new Map<string, ReturnType<typeof safeFetch>>();
  const { turns, failed } = await dueDocuments(jobs, new Date(started));
  result.failed = failed;
  const fetched = new Map<string, number>();
  // Another import holds these turns: a further download would be thrown away.
  const busy = new Set<string>();
  const attach: AttachSource = async (orgId, ...rest) => {
    const attached = await deps.attach(orgId, ...rest);
    if (attached === "busy") busy.add(orgId);
    return attached;
  };

  for (const c of turns) {
    if (
      result.requests >= SWEEP_LIMITS.requests ||
      now() - started >= SWEEP_LIMITS.durationMs
    ) {
      break;
    }
    if (busy.has(c.orgId)) continue;
    // Only documents really handed to a fetch count toward the cap.
    if ((fetched.get(c.orgId) ?? 0) >= SWEEP_LIMITS.perOrg) continue;
    result.considered++;
    const checked = checkPdfUrl(c.link);
    const host = checked.ok ? checked.host : null;
    if (host && pacer.tripped(host)) {
      if (!result.skippedHosts.includes(host)) result.skippedHosts.push(host);
      await pauseDocument(c).catch((err) =>
        log.warn("document pause failed", {
          orgId: c.orgId,
          documentId: c.id,
          errorMessage: err instanceof Error ? err.message : String(err),
        }),
      );
      continue;
    }
    if (host && (perHost.get(host) ?? 0) >= SWEEP_LIMITS.perHost) continue;

    const guarded = ((url, opts) => {
      const key = `${c.orgId}|${url}`;
      const known = shared.get(key);
      if (known) return known;
      const request = (async () => {
        const target = new URL(url).hostname;
        await pacer.wait(target);
        result.requests++;
        perHost.set(target, (perHost.get(target) ?? 0) + 1);
        try {
          const res = await real(url, opts);
          pacer.record(target, res.status >= 500 || res.status === 429);
          return res;
        } catch (err) {
          pacer.record(target, !(err instanceof UnsafeAddressError));
          throw err;
        }
      })();
      shared.set(key, request);
      return request;
    }) as typeof safeFetch;

    fetched.set(c.orgId, (fetched.get(c.orgId) ?? 0) + 1);
    await fetchOne(c, attach, guarded, result);
  }

  log.info("document fetch sweep", { ...result });
  return result;
}
