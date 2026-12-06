/**
 * Safe subset of a `connector_sync_state` row. Nothing here can carry a
 * cursor, a mailbox id, a host or free text: kinds come from a fixed map,
 * errors from a code whitelist and counts from top-level numbers only.
 */
export type SyncRowInput = {
  connector: string;
  lastStartedAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  lastCountsJson: unknown;
};

export const SYNC_KINDS = [
  "mydata_received",
  "mydata_transmitted",
  "mailbox",
] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];
export type SyncState = "ok" | "error" | "never_synced";

export type SyncConnector = {
  kind: SyncKind;
  state: SyncState;
  lastSuccessAt: string | null;
  lastStartedAt: string | null;
  hoursSinceSuccess: number | null;
  lastError: string | null;
  counts: Record<string, number>;
};

const MAX_COUNTS = 12;

function resolveKind(connector: string): SyncKind | null {
  if (connector === "mydata:received") return "mydata_received";
  if (connector === "mydata:transmitted") return "mydata_transmitted";
  if (connector.startsWith("mailbox:")) return "mailbox";
  return null;
}

function safeError(lastError: string | null): string | null {
  if (!lastError) return null;
  return /^[a-z][a-z0-9_]{0,39}$/.test(lastError) ? lastError : "error";
}

function safeCounts(raw: unknown): Record<string, number> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const result: Record<string, number> = {};
  let n = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (n >= MAX_COUNTS) break;
    if (key === "__proto__" || !/^[a-zA-Z_]{1,30}$/.test(key)) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    result[key] = value;
    n += 1;
  }
  return result;
}

/** Null for a connector this tool does not know, so it is left out. */
export function normalizeConnectorRow(
  row: SyncRowInput,
  now: Date,
): SyncConnector | null {
  const kind = resolveKind(row.connector);
  if (!kind) return null;
  const state: SyncState = row.lastError
    ? "error"
    : row.lastSuccessAt
      ? "ok"
      : "never_synced";
  const hours = row.lastSuccessAt
    ? Math.max(
        0,
        Math.round(
          ((now.getTime() - row.lastSuccessAt.getTime()) / 3600000) * 10,
        ) / 10,
      )
    : null;
  return {
    kind,
    state,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    lastStartedAt: row.lastStartedAt?.toISOString() ?? null,
    hoursSinceSuccess: hours,
    lastError: safeError(row.lastError),
    counts: safeCounts(row.lastCountsJson),
  };
}

export function neverSyncedConnector(kind: SyncKind): SyncConnector {
  return {
    kind,
    state: "never_synced",
    lastSuccessAt: null,
    lastStartedAt: null,
    hoursSinceSuccess: null,
    lastError: null,
    counts: {},
  };
}
