export interface HostFetchInit {
  method?: "GET" | "HEAD" | "POST";
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

export interface HostFetchResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** Fixed error codes of the host port; never carries a URL or a secret. */
export type HostErrorCode =
  | "host_not_allowed"
  | "timeout"
  | "too_large"
  | "redirect"
  | "setup"
  | "fetch_failed";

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
  /** Start a timer. Returns a function to call when done. */
  time(
    operation: string,
  ): (message?: string, data?: Record<string, unknown>) => void;
}

/**
 * What core gives a country package. One instance per package, limited to the
 * outbound hosts that package declares. The port grows with its callers; a
 * package never reaches the database or core modules.
 */
export interface CountryHost {
  /** HTTPS to a declared host only. Throws HostError, never returns a body for another host. */
  fetch(url: string, init?: HostFetchInit): Promise<HostFetchResponse>;
  log(name: string): HostLogger;
}
