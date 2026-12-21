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
  /** True when the operator's OUTBOUND_ALLOWED_HOSTS lists the URL's host and port. */
  isOperatorListed(url: URL): boolean;
  logger(name: string): HostLogger;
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
      url.port === "" &&
      declaredHosts.has(url.hostname)) ||
    deps.isOperatorListed(url);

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
        // Named fields only: a caller's extra keys (allowPrivate, signal, ...) never reach core.
        return await deps.fetch(url.href, {
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
          maxBytes: init?.maxBytes,
          timeoutMs: init?.timeoutMs,
          maxRedirects: init?.maxRedirects,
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
