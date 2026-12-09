import ipaddr from "ipaddr.js";
import { isAllowedInPrivateMode } from "./assert-public-address";

export class AllowlistError extends Error {
  name = "AllowlistError";
}

/** Env var holding the operator's comma-separated list of `host:port` entries. */
export const ALLOWLIST_ENV = "OUTBOUND_ALLOWED_HOSTS";

/** Parsed entries as lowercase `host:port` keys. IPv6 hosts keep their brackets. */
export type Allowlist = ReadonlySet<string>;

const ENTRY = /^(\[[0-9a-f:.]+\]|[^\s:/@*[\]%]+):([1-9]\d{0,4})$/;

/** The port a request uses: the one in the URL, else 80 for http and 443 for https. */
export function effectivePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "http:" ? 80 : 443;
}

function parseEntry(entry: string): string {
  // Never print userinfo from a mistyped entry into logs.
  const shown = entry.replace(/^.*@/, "***@");
  const match = ENTRY.exec(entry);
  if (!match) {
    throw new AllowlistError(`${ALLOWLIST_ENV}: "${shown}" is not host:port`);
  }
  const [, host, portText] = match;
  if (Number(portText) > 65535 || host.endsWith(".")) {
    throw new AllowlistError(`${ALLOWLIST_ENV}: "${shown}" is not host:port`);
  }
  // The host must already be in the form the URL parser produces, so that an
  // entry and a request URL for the same host always compare equal.
  let canonical: string;
  try {
    canonical = new URL(`http://${host}`).hostname;
  } catch {
    throw new AllowlistError(`${ALLOWLIST_ENV}: "${shown}" is not host:port`);
  }
  if (canonical !== host) {
    throw new AllowlistError(
      `${ALLOWLIST_ENV}: "${shown}" is not in canonical form`,
    );
  }
  const bare = host.startsWith("[") ? host.slice(1, -1) : host;
  if (ipaddr.isValid(bare) && !isAllowedInPrivateMode(bare)) {
    throw new AllowlistError(
      `${ALLOWLIST_ENV}: "${shown}" is an address that is never allowed`,
    );
  }
  return `${host}:${Number(portText)}`;
}

/**
 * Parses the comma-separated allowlist. Empty or unset gives an empty list.
 * Only exact `host:port` entries are accepted; anything else throws, so a
 * typo stops the process instead of silently shrinking or widening the list.
 */
export function parseAllowlist(raw: string | undefined): Allowlist {
  const entries = (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e !== "");
  return new Set(entries.map(parseEntry));
}

let cached: { raw: string | undefined; list: Allowlist } | undefined;

/** The deployment's allowlist, parsed once per distinct env value. */
export function outboundAllowlist(
  env: Record<string, string | undefined> = process.env,
): Allowlist {
  const raw = env[ALLOWLIST_ENV];
  if (!cached || cached.raw !== raw) {
    cached = { raw, list: parseAllowlist(raw) };
  }
  return cached.list;
}

/** True when the URL's host and effective port are an exact entry. */
export function isListed(list: Allowlist, url: URL): boolean {
  return list.has(`${url.hostname}:${effectivePort(url)}`);
}
