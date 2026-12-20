import {
  HostError,
  type CountryHost,
  type CountryProvider,
  type HostFetchResponse,
  type HostLogger,
} from "@opentab/country-kit";
import { decryptConfig } from "./crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the host needs from core; tests pass fakes, `default-host-deps.ts` the real ones. */
export interface HostDeps {
  fetch(
    url: string,
    init: {
      method?: "GET" | "HEAD" | "POST";
      headers?: Record<string, string>;
      body?: string;
      maxBytes?: number;
      timeoutMs?: number;
      allowListedHosts: true;
      /** Checked on the first URL and on every redirect hop. */
      hostAllowed(url: URL): boolean;
    },
  ): Promise<HostFetchResponse>;
  /** Operator's OUTBOUND_ALLOWED_HOSTS as `host:port` keys. */
  operatorHosts(): ReadonlySet<string>;
  /** Stored config of the org's active credential, or undefined. */
  loadStoredConfig(
    orgId: string,
    countryCode: string,
    kind: string,
  ): Promise<Record<string, unknown> | undefined>;
  logger(name: string): HostLogger;
  now(): Date;
}

function urlPort(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === "http:" ? 80 : 443;
}

/**
 * The port one country package gets: it may call the hosts its integrations
 * declare (plus the operator's own list) and read credentials of the kinds it
 * declares, nothing else.
 */
export function createCountryHost(
  provider: CountryProvider,
  deps: HostDeps,
): CountryHost {
  const kinds = new Map(provider.integrations.map((i) => [i.kind, i]));
  const declaredHosts = new Set(
    provider.integrations.flatMap((i) =>
      (i.outboundHosts ?? []).map((h) => h.toLowerCase()),
    ),
  );

  // Also handed to the fetch, which applies it to every redirect hop.
  const hostAllowed = (url: URL): boolean =>
    (url.protocol === "https:" && declaredHosts.has(url.hostname)) ||
    deps.operatorHosts().has(`${url.hostname}:${urlPort(url)}`);

  return {
    async fetch(rawUrl, init) {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        throw new HostError("host_not_allowed");
      }
      if (!hostAllowed(url)) throw new HostError("host_not_allowed");
      try {
        return await deps.fetch(url.href, {
          ...init,
          allowListedHosts: true,
          hostAllowed,
        });
      } catch {
        // The cause can hold the URL or a header; the package gets a code.
        throw new HostError("fetch_failed");
      }
    },
    log: (name) =>
      deps.logger(`country.${provider.code.toLowerCase()}.${name}`),
    now: () => deps.now(),
    credentials: {
      async load(orgId, kind) {
        const integration = kinds.get(kind);
        if (!integration) throw new HostError("kind_not_declared");
        // A non-UUID would make the database throw an error that holds SQL.
        if (!UUID.test(orgId)) throw new HostError("no_credentials");
        const stored = await deps.loadStoredConfig(orgId, provider.code, kind);
        if (!stored) throw new HostError("no_credentials");
        try {
          return decryptConfig(stored, integration.publicFields ?? []);
        } catch {
          throw new HostError("no_credentials");
        }
      },
    },
  };
}
