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

/** `module.kebab-case-of-message`, for calls that pass no `event`. */
export function defaultEvent(module: string, message: string): string {
  const slug = message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${module}.${slug || "log"}`;
}

type KeyKind = "id" | "token" | "text" | "num" | "list" | "slug";

/**
 * Remote allow-list: the only keys that leave the process. Exact names, no
 * wildcards. A key that is not here stays local until someone adds it.
 */
export const REMOTE_KEYS: Record<string, KeyKind> = {
  module: "token",
  event: "slug",
  errorCode: "token",
  traceId: "id",
  orgId: "id",
  invoiceId: "id",
  expenseId: "id",
  contactId: "id",
  packageId: "id",
  jobId: "id",
  documentId: "id",
  requestId: "id",
  kind: "token",
  model: "token",
  country: "token",
  status: "token",
  queue: "token",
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

function passes(kind: KeyKind, value: unknown): boolean {
  if (kind === "num") {
    return isFiniteNumber(value) || typeof value === "boolean";
  }
  if (kind === "text") return typeof value === "string";
  // Key names reported by a first pass, so a second pass keeps them.
  if (kind === "slug") {
    return (
      typeof value === "string" &&
      value.length <= 80 &&
      /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(value) &&
      !/\d{6}|[a-z0-9]{24}/.test(value)
    );
  }
  if (kind === "list") {
    return (
      typeof value === "string" &&
      /^[A-Za-z0-9_,]{1,420}$/.test(value) &&
      scrubText(value, 500) === value
    );
  }
  if (isFiniteNumber(value)) return true;
  if (typeof value !== "string") return false;
  if (kind === "id") return /^(?=.*\D)[A-Za-z0-9_-]{6,64}$/.test(value);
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
