import { SCHEDULER_JOB_IDS } from "./scheduler-ids";
import { scrubText } from "./scrub-text";
import { cutFailedQuery, errorFields } from "./error-fields";

/** Fields that must never appear in stdout log output. */
const REDACTED_KEYS = new Set([
  "apikey",
  "api_key",
  "password",
  "secret",
  "token",
  "authorization",
  "cookie",
  "apiKeyEncrypted",
  "apiKeyIv",
  "secretAccessKey",
  "accessKeyId",
  "subscriptionKey",
  "aadeUserId",
  "configJson",
  "responseBody",
  "requestXml",
  "responseXml",
]);

function walk(value: unknown): unknown {
  if (typeof value === "string") return cutFailedQuery(value);
  if (value instanceof Error) return redactLocal(errorFields(value));
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === "object") {
    return redactLocal(value as Record<string, unknown>);
  }
  return value;
}

/**
 * Stdout redaction: deny-listed keys, at any depth and inside arrays, and a
 * string that holds a query text (message, stack, cause) cut to its short form.
 */
export function redactLocal(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    clean[key] =
      REDACTED_KEYS.has(key) || REDACTED_KEYS.has(key.toLowerCase())
        ? "[REDACTED]"
        : walk(value);
  }
  return clean;
}

const EVENT_MAX = 128;

/** `module.kebab-case-of-message`, cut at a hyphen to fit 128 characters. */
export function defaultEvent(module: string, message: string): string {
  const slug = message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Room for ".log" at least, so the name fits even for a huge module.
  const name = module.slice(0, EVENT_MAX - 4);
  const max = EVENT_MAX - name.length - 1;

  let cut = slug.slice(0, max);
  const lastHyphen = cut.lastIndexOf("-");
  if (slug.length > max && lastHyphen > 0) cut = cut.slice(0, lastHyphen);
  cut = cut.replace(/-+$/, "");

  return `${name}.${cut || "log"}`;
}

type KeyKind =
  "id" | "traceId" | "code" | "jobId" | "token" | "text" | "num" | "list";

/**
 * Remote allow-list: the only keys that leave the process. Exact names, no
 * wildcards. A key that is not here stays local until someone adds it.
 */
export const REMOTE_KEYS: Record<string, KeyKind> = {
  module: "code",
  event: "code",
  errorCode: "code",
  traceId: "traceId",
  orgId: "id",
  invoiceId: "id",
  expenseId: "id",
  contactId: "id",
  packageId: "id",
  jobId: "jobId",
  documentId: "id",
  requestId: "id",
  kind: "token",
  model: "token",
  country: "token",
  status: "code",
  queue: "code",
  operation: "token",
  provider: "token",
  errorName: "token",
  count: "num",
  durationMs: "num",
  attempt: "num",
  attempts: "num",
  statusCode: "num",
  fileSize: "num",
  fileCount: "num",
  retryable: "num",
  errorMessage: "text",
  error: "text",
  reason: "text",
  droppedKeys: "list",
};

// "insert contacts 23505 contacts_vat_uq": operation, SQLSTATE, constraint.
const DB_ERROR =
  /^(?:(?:insert|update|delete|select) [a-z0-9_]{1,63} )?[0-9A-Z]{5}(?: [A-Za-z0-9_]{1,63})?$/;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Fixed code names (module, event, queue, error code, status): letters and
// digits joined by `. _ : -`, no long digit or unbroken alphanumeric run.
function isCode(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    /^[A-Za-z0-9]+(?:[._:-][A-Za-z0-9]+)*$/.test(value) &&
    !/\d{6}|[A-Za-z0-9]{24}/.test(value)
  );
}

// Job ids the app makes: counters ("42"), uuids, "repeat:<md5>:<ms>", per-org
// "repeat:<scheduler id>:<ms>" (over 64 characters) and the fixed scheduler names.
function isJobId(value: unknown): boolean {
  if (isFiniteNumber(value)) return true;
  if (typeof value !== "string") return false;
  if (
    /^\d{1,15}$/.test(value) ||
    /^repeat:[a-f0-9]{32}:\d{10,13}$/.test(value) ||
    (/^repeat:[A-Za-z0-9-]{1,100}:\d{10,13}$/.test(value) &&
      !/[A-Za-z0-9]{24}/.test(value)) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    return true;
  }
  return SCHEDULER_JOB_IDS.includes(value);
}

// Row ids are uuid columns (packages/db/src/schema); trace ids are the 32
// hex digits of a W3C trace id. No allow-listed id is a text or integer column.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRACE_ID = /^[0-9a-f]{32}$/;

function passes(kind: KeyKind, value: unknown): boolean {
  if (kind === "num") {
    return isFiniteNumber(value) || typeof value === "boolean";
  }
  if (kind === "text") return typeof value === "string";
  if (kind === "list") {
    return (
      typeof value === "string" &&
      /^[A-Za-z0-9_,]{1,420}$/.test(value) &&
      scrubText(value, 500) === value
    );
  }
  if (kind === "code") return isCode(value);
  if (kind === "jobId") return isJobId(value);
  if (kind === "traceId" || kind === "id") {
    return (
      typeof value === "string" && (kind === "id" ? UUID : TRACE_ID).test(value)
    );
  }
  if (isFiniteNumber(value)) return true;
  if (typeof value !== "string") return false;
  return /^[A-Za-z0-9._:/-]{1,64}$/.test(value) && scrubText(value) === value;
}

/**
 * Scrub the message and keep only allow-listed keys whose values pass their
 * check. Dropped key names (names only, at most 10) go in droppedKeys.
 */
export function redactRemote(
  message: string,
  data: Record<string, unknown> = {},
): { message: string; attributes: Record<string, unknown> } {
  const attributes: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const kind = Object.prototype.hasOwnProperty.call(REMOTE_KEYS, key)
      ? REMOTE_KEYS[key]
      : undefined;
    if (kind === undefined || !passes(kind, value)) {
      if (
        dropped.length < 10 &&
        /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) &&
        scrubText(key) === key
      ) {
        dropped.push(key);
      }
      continue;
    }
    // A database error's description is ours: a long constraint name stays.
    const ours = key === "error" && DB_ERROR.test(value as string);
    attributes[key] =
      kind === "text" && !ours ? scrubText(value as string) : value;
  }
  if (dropped.length) attributes.droppedKeys = dropped.join(",");
  return { message: scrubText(message), attributes };
}
