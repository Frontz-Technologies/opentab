import {
  effectivePort,
  isListed,
  outboundAllowlist,
  type Allowlist,
} from "./allowlist";

/** Env settings that move an outside service to another address. */
export const MYDATA_API_BASE_URL_ENV = "MYDATA_API_BASE_URL";
const OVERRIDE_ENVS = [MYDATA_API_BASE_URL_ENV] as const;

type Env = Record<string, string | undefined>;

export class OutboundConfigError extends Error {
  name = "OutboundConfigError";
}

/**
 * The override URL from the environment, or `undefined` when unset or blank.
 * Rejects anything but a plain http(s) base: credentials, query and fragment
 * are errors. A trailing slash is dropped.
 */
function readOverride(name: string, env: Env): URL | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundConfigError(`${name} is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new OutboundConfigError(`${name} must be an http or https URL`);
  }
  if (url.username || url.password) {
    throw new OutboundConfigError(`${name} must not contain credentials`);
  }
  if (url.search || url.hash || raw.includes("?") || raw.includes("#")) {
    throw new OutboundConfigError(
      `${name} must not contain a query or fragment`,
    );
  }
  return url;
}

/**
 * The base URL for one outside service: the override named by `name` when
 * set, else `fallback`. No trailing slash.
 */
export function resolveBaseUrl(
  name: string,
  fallback: string,
  env: Env = process.env,
): string {
  const override = readOverride(name, env);
  const base = override ? override.href : fallback;
  return base.replace(/\/+$/, "");
}

/** Active overrides as `NAME=host:port`, nothing else from the URL. */
export function describeOverrides(env: Env = process.env): string[] {
  const out: string[] = [];
  for (const name of OVERRIDE_ENVS) {
    const url = readOverride(name, env);
    if (url) out.push(`${name}=${url.hostname}:${effectivePort(url)}`);
  }
  return out;
}

/**
 * Boot check for the web server: logs the active settings, or prints the
 * error and exits with code 1. Next keeps serving (every page a 500) when an
 * instrumentation hook only throws, so the process must end here.
 */
export function checkOutboundConfigOrExit(
  env: Env = process.env,
  exit: (code: number) => never = process.exit,
): void {
  try {
    for (const line of assertOutboundConfig(env)) {
      console.info(`[outbound] ${line}`);
    }
  } catch (err) {
    console.error(
      `[outbound] ${err instanceof Error ? err.message : "invalid configuration"}`,
    );
    exit(1);
  }
}

/** Throws unless the named override is unset or an exact allowlist entry. */
export function assertOverrideListed(
  name: string,
  env: Env = process.env,
): void {
  const url = readOverride(name, env);
  if (url && !isListed(outboundAllowlist(env), url)) {
    throw new OutboundConfigError(
      `${name} points at ${url.hostname}:${effectivePort(url)}, which is not in OUTBOUND_ALLOWED_HOSTS`,
    );
  }
}

/**
 * Startup check, same in every mode: a malformed list or override throws,
 * and so does an override whose `host:port` is not an exact allowlist entry.
 * Returns the lines to log (overrides, then list entries).
 */
export function assertOutboundConfig(env: Env = process.env): string[] {
  const list: Allowlist = outboundAllowlist(env);
  for (const name of OVERRIDE_ENVS) assertOverrideListed(name, env);
  return [
    ...describeOverrides(env),
    ...[...list].map((entry) => `OUTBOUND_ALLOWED_HOSTS=${entry}`),
  ];
}
