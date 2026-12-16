import { scrubText } from "./scrub-text";

/** Fields that must never appear in stdout log output. */
const REDACTED_KEYS = new Set([
  "apiKey",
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
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === "object") {
    return redactLocal(value as Record<string, unknown>);
  }
  return value;
}

/** Stdout redaction: deny-listed keys, at any depth and inside arrays. */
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

/**
 * `module.kebab-case-of-message`, for calls that pass no `event`. The slug is
 * cut at a hyphen so the whole name stays within 128 characters, the cap
 * remote code names must meet.
 */
export function defaultEvent(module: string, message: string): string {
  const slug = message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Room for ".log" at least, so the name fits even for a huge module.
  const name = module.slice(0, EVENT_MAX - 4);
  const max = EVENT_MAX - name.length - 1;

  let cut = slug;
  if (slug.length > max) {
    cut = slug.slice(0, max);
    const lastHyphen = cut.lastIndexOf("-");
    if (lastHyphen > 0) cut = cut.slice(0, lastHyphen);
  }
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

// BullMQ ids: counters ("42"), uuids, the default repeat id
// "repeat:<md5>:<ms>", and short names such as "nightly-backup" or
// "repeat:<scheduler id>:<ms>" (per-org scheduler ids, such as
// "repeat:mydata-sync-<org uuid>:<ms>", exceed 64 characters). Any other string must hold no 24-character
// alphanumeric run, so a token never passes as an id.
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
  return /^[A-Za-z0-9:_-]{1,64}$/.test(value) && !/[A-Za-z0-9]{24}/.test(value);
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
  if (kind === "traceId")
    return typeof value === "string" && TRACE_ID.test(value);
  if (kind === "id") return typeof value === "string" && UUID.test(value);
  if (isFiniteNumber(value)) return true;
  if (typeof value !== "string") return false;
  return /^[A-Za-z0-9._:/-]{1,64}$/.test(value) && scrubText(value) === value;
}

/**
 * Remote redaction: the message is scrubbed and only allow-listed keys whose
 * values pass their check are kept. Dropped key names (names only, at most
 * 10) go in `droppedKeys` so a developer can see what to add.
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
    attributes[key] = kind === "text" ? scrubText(value as string) : value;
  }
  if (dropped.length) attributes.droppedKeys = dropped.join(",");
  return { message: scrubText(message), attributes };
}
