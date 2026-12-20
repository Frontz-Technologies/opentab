export interface HostFetchInit {
  method?: "GET" | "HEAD" | "POST";
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface HostFetchResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** Fixed error codes of the host port; never carries a URL or a secret. */
export type HostErrorCode =
  "host_not_allowed" | "kind_not_declared" | "no_credentials" | "fetch_failed";

export class HostError extends Error {
  name = "HostError";
  constructor(readonly code: HostErrorCode) {
    super(code);
  }
}

export interface HostLogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

/**
 * What core gives a country package. One instance per package, limited to the
 * integration kinds and outbound hosts that package declares. The port grows
 * with its callers; a package never reaches the database or core modules.
 */
export interface CountryHost {
  /** HTTPS to a declared host only. Throws HostError, never returns a body for another host. */
  fetch(url: string, init?: HostFetchInit): Promise<HostFetchResponse>;
  log(name: string): HostLogger;
  now(): Date;
  credentials: {
    /** Decrypted config of the org's active credential for a declared kind. */
    load(orgId: string, kind: string): Promise<Record<string, unknown>>;
  };
}
