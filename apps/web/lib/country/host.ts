import {
  HostError,
  type CountryHost,
  type CountryProvider,
  type HostFetchResponse,
  type HostLogger,
} from "@opentab/country-kit";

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
      maxRedirects?: number;
      allowListedHosts: true;
      /** Checked on the first URL and on every redirect hop. */
      hostAllowed(url: URL): boolean;
    },
  ): Promise<HostFetchResponse>;
  /** Operator's OUTBOUND_ALLOWED_HOSTS as `host:port` keys. */
  operatorHosts(): ReadonlySet<string>;
  logger(name: string): HostLogger;
}

function urlPort(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === "http:" ? 80 : 443;
}

/** Declared hosts compare in their URL form, so a unicode name matches its punycode. */
function hostnameOf(host: string): string {
  return new URL(`https://${host}`).hostname;
}

/**
 * The port one country package gets: it may call the hosts its integrations
 * declare (https, port 443) plus the operator's own list, nothing else.
 */
export function createCountryHost(
  provider: CountryProvider,
  deps: HostDeps,
): CountryHost {
  const declaredHosts = new Set(
    provider.integrations.flatMap((i) =>
      (i.outboundHosts ?? []).map(hostnameOf),
    ),
  );

  const hostAllowed = (url: URL): boolean =>
    (url.protocol === "https:" &&
      urlPort(url) === 443 &&
      declaredHosts.has(url.hostname)) ||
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
      let refusedHop = false;
      try {
        return await deps.fetch(url.href, {
          ...init,
          allowListedHosts: true,
          hostAllowed: (hop) => {
            const ok = hostAllowed(hop);
            if (!ok) refusedHop = true;
            return ok;
          },
        });
      } catch (error) {
        // The cause can hold the URL or a header; the package gets a code.
        if (error instanceof HostError) throw error;
        throw new HostError(refusedHop ? "host_not_allowed" : "fetch_failed");
      }
    },
    log: (name) =>
      deps.logger(`country.${provider.code.toLowerCase()}.${name}`),
  };
}
