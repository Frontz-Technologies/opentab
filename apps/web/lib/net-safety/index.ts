/**
 * Guarded outbound HTTPS for URLs that originate outside the app. safeFetch:
 * https only, re-validates each hop, caps size and time.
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
  OPERATOR_LOOKUPS,
  UnsafeAddressError,
} from "./assert-public-address";
export { AllowlistError, isListed, outboundAllowlist } from "./allowlist";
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
export type { SafeFetchResponse } from "./safe-fetch";
