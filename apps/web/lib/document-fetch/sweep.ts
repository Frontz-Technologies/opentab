import { and, asc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_PDF_STATE as STATE,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import { safeFetch, UnsafeAddressError } from "@/lib/net-safety";
import { fetchDocumentPdf } from "./fetch-document";
import { HostPacer } from "./host-pacing";
import { checkPdfUrl } from "./url-policy";

const log = createLogger("document-fetch");

export const SWEEP_LIMITS = {
  requests: 40,
  perOrg: 10,
  perHost: 20,
  durationMs: 4 * 60 * 1000,
  scan: 500,
  scanPerOrg: 100,
} as const;
const HOST_PAUSE_MS = 60 * 60 * 1000;

const LINKED = [
  INBOUND_DOCUMENT_STATUS.MATCHED,
  INBOUND_DOCUMENT_STATUS.CONFIRMED,
];
const SOURCES = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
];

export interface SweepDeps {
  fetchImpl?: typeof safeFetch;
  pacer?: HostPacer;
  now?: () => number;
}

export interface SweepResult {
  considered: number;
  requests: number;
  states: Record<string, number>;
  skippedHosts: string[];
}

interface Candidate {
  id: string;
  orgId: string;
  link: string;
}

/**
 * Documents due now, oldest waiting first, organisations taking turns. At most
 * `scanPerOrg` rows per organisation and `scan` in all are read, best-ranked
 * first (each organisation's oldest, then the next oldest of each), so one
 * organisation with a long backlog cannot hide the others. The
 * per-organisation cap of places is applied by the caller, on documents it
 * really fetches: one that waits behind a paused host must not use up a
 * place. A blank link, or one that is not text, is never due.
 */
async function dueDocuments(now: Date): Promise<Candidate[]> {
  const link = sql<string>`${inboundDocuments.rawPayloadJson}->>'downloadingInvoiceUrl'`;
  const waiting = sql<Date>`coalesce(${inboundDocuments.pdfNextAttemptAt}, ${inboundDocuments.createdAt})`;
  const ranked = db
    .select({
      id: inboundDocuments.id,
      orgId: inboundDocuments.orgId,
      link: link.as("link"),
      waiting: waiting.as("waiting"),
      rank: sql<number>`row_number() over (partition by ${inboundDocuments.orgId} order by ${waiting} asc, ${inboundDocuments.id} asc)`.as(
        "rank",
      ),
    })
    .from(inboundDocuments)
    .where(
      and(
        inArray(inboundDocuments.status, LINKED),
        inArray(inboundDocuments.source, SOURCES),
        isNull(inboundDocuments.filePath),
        sql`jsonb_typeof(${inboundDocuments.rawPayloadJson}->'downloadingInvoiceUrl') = 'string'`,
        // Blank the way `trim()` sees it: the database does not count the
        // no-break space or the byte order mark as space.
        sql`${link} ~ '[^[:space:]\\u00a0\\ufeff]'`,
        or(
          isNull(inboundDocuments.pdfState),
          sql`${inboundDocuments.pdfState} = ${STATE.PENDING}`,
        ),
        or(
          isNull(inboundDocuments.pdfNextAttemptAt),
          lte(inboundDocuments.pdfNextAttemptAt, now),
        ),
      ),
    )
    .as("ranked");
  const rows = await db
    .select({ id: ranked.id, orgId: ranked.orgId, link: ranked.link })
    .from(ranked)
    .where(lte(ranked.rank, SWEEP_LIMITS.scanPerOrg))
    .orderBy(asc(ranked.rank), asc(ranked.waiting))
    .limit(SWEEP_LIMITS.scan);

  const byOrg = new Map<string, Candidate[]>();
  for (const r of rows) {
    const list = byOrg.get(r.orgId) ?? [];
    list.push(r);
    byOrg.set(r.orgId, list);
  }
  const turns: Candidate[] = [];
  const longest = Math.max(0, ...[...byOrg.values()].map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of byOrg.values()) if (list[i]) turns.push(list[i]);
  }
  return turns;
}

/**
 * Moves a document of a failing host out by an hour without counting an
 * attempt. Only a document that is still waiting and due: one that was
 * attached, failed, skipped or claimed by another run since the scan stays as
 * it is.
 */
async function pauseDocument(c: Candidate): Promise<void> {
  const now = new Date();
  await db
    .update(inboundDocuments)
    .set({
      pdfState: STATE.PENDING,
      pdfNextAttemptAt: new Date(now.getTime() + HOST_PAUSE_MS),
    })
    .where(
      and(
        eq(inboundDocuments.id, c.id),
        eq(inboundDocuments.orgId, c.orgId),
        inArray(inboundDocuments.status, LINKED),
        isNull(inboundDocuments.filePath),
        or(
          isNull(inboundDocuments.pdfState),
          eq(inboundDocuments.pdfState, STATE.PENDING),
        ),
        or(
          isNull(inboundDocuments.pdfNextAttemptAt),
          lte(inboundDocuments.pdfNextAttemptAt, now),
        ),
      ),
    );
}

/** Fetches one document and tallies its state; a throw is logged and counted, never raised. */
async function fetchOne(
  c: Candidate,
  guarded: typeof safeFetch,
  result: SweepResult,
): Promise<void> {
  try {
    const state = await fetchDocumentPdf(c.orgId, c.id, guarded);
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
 * One pass over the documents that are due. Bounded and polite: at most 40
 * requests, 10 documents per organisation, 20 requests per host and 4
 * minutes; 2 seconds between requests to one host; a host that fails three
 * times in a row is skipped for the rest of the pass. Documents of one
 * organisation with the same link share one request. One document that
 * always fails never blocks the others, and a pass that stops half-way is
 * safe to run again (each document is claimed and recorded on its own).
 */
export async function runDocumentFetchSweep(
  deps: SweepDeps = {},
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
  };
  const perHost = new Map<string, number>();
  const shared = new Map<string, ReturnType<typeof safeFetch>>();
  const due = await dueDocuments(new Date(started));
  const fetched = new Map<string, number>();

  for (const c of due) {
    if (
      result.requests >= SWEEP_LIMITS.requests ||
      now() - started >= SWEEP_LIMITS.durationMs
    ) {
      break;
    }
    // Only documents really handed to a fetch count toward the cap.
    if ((fetched.get(c.orgId) ?? 0) >= SWEEP_LIMITS.perOrg) continue;
    result.considered++;
    const checked = checkPdfUrl(c.link);
    const host = checked.ok ? checked.host : null;
    if (host && pacer.tripped(host)) {
      if (!result.skippedHosts.includes(host)) result.skippedHosts.push(host);
      await pauseDocument(c).catch(() => undefined);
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
    await fetchOne(c, guarded, result);
  }

  log.info("document fetch sweep", { ...result });
  return result;
}
