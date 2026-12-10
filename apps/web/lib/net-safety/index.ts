/**
 * Net-safety module: guarded outbound HTTPS for URLs that originate outside
 * the app (mailbox links, provider-supplied URLs).
 *
 * Public surface: `safeFetch` (https only, every hop re-validated, pinned
 * connection address, size and time caps) and `assertPublicAddress` (all DNS
 * answers must be public unicast addresses). The exact-host allowlist
 * (`OUTBOUND_ALLOWED_HOSTS`) is exported too.
 * Internal to the module: the IP
 * range check and the redirect loop.
 *
 * @example
 *   import { safeFetch } from "@/lib/net-safety";
 *
 *   const res = await safeFetch("https://example.com/invoice.pdf", {
 *     maxBytes: 5 * 1024 * 1024,
 *   });
 *   if (res.status === 200) use(res.body);
 */
export {
  assertPublicAddress,
  assertPublicAddresses,
  UnsafeAddressError,
} from "./assert-public-address";
export type { PublicAddress } from "./assert-public-address";
export {
  ALLOWLIST_ENV,
  AllowlistError,
  isListed,
  outboundAllowlist,
  parseAllowlist,
} from "./allowlist";
export type { Allowlist } from "./allowlist";
export {
  assertOutboundConfig,
  assertOverrideListed,
  checkOutboundConfigOrExit,
  describeOverrides,
  MYDATA_API_BASE_URL_ENV,
  OutboundConfigError,
  resolveBaseUrl,
} from "./outbound-config";
export { safeFetch, safeFetchStream, SafeFetchError } from "./safe-fetch";
export type {
  SafeFetchOptions,
  SafeFetchResponse,
  SafeFetchStreamResponse,
} from "./safe-fetch";
