const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True for a UUID-shaped string. Exported functions that take an id from a
 * caller check it first, so a malformed id behaves like an unknown one
 * instead of reaching the database as a raw error.
 */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
