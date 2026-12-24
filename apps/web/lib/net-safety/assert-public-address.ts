import ipaddr from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { lookupTimeout, sharedLookupLimiter } from "./lookup-limit";

/**
 * Thrown when a hostname resolves to a non-public (private, loopback) address.
 * reason `unresolved`: no usable answer (none, or 0.0.0.0 from DNS filter).
 */
export class UnsafeAddressError extends Error {
  name = "UnsafeAddressError";
  constructor(
    message: string,
    readonly reason: "non_public" | "unresolved" = "non_public",
  ) {
    super(message);
  }
}

/** The key for hosts the operator chose (not an organisation): one shared share. */
export const OPERATOR_LOOKUPS = "operator";

/** 0.0.0.0 or :: : what a DNS filter answers for a blocked name. */
function isUnspecified(ip: string): boolean {
  try {
    return ipaddr.parse(ip).range() === "unspecified";
  } catch {
    return false;
  }
}

/** A resolved public IP address with its IP version. */
export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

/**
 * True for a public unicast address. Unwraps IPv4-mapped IPv6 first; invalid IP
 * strings return false.
 */
function isPublicIp(ip: string): boolean {
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(ip);
  } catch {
    return false;
  }
  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      addr = v6.toIPv4Address();
    } else if (v6.parts.slice(0, 6).every((part) => part === 0)) {
      // IPv4-compatible (::a.b.c.d) and ::1 are never public.
      return false;
    }
  }
  return addr.range() === "unicast" && !isMetadataAddress(addr);
}

// Known cloud metadata endpoints, refused in every mode: some are unique-local
// or public, so range checks alone would miss them. The local-use NAT64 range
// (RFC 8215) is blocked; other NAT64 prefixes are covered by the exact-host
// allowlist.
const METADATA_PREFIX_V6 = ipaddr.IPv6.parse("fd00:ec2::");
const LOCAL_NAT64_PREFIX = ipaddr.IPv6.parse("64:ff9b:1::");
const METADATA_ADDRESSES = new Set([
  "fd00:ec2::254",
  "fd20:ce::254",
  "fd00:c1::a9fe:a9fe",
  // IPv4 platform endpoint that sits in ordinary public address space.
  "168.63.129.16",
]);

/** `isMetadataAddress` for a string; exported so a test can reach it. */
export function isMetadataIp(ip: string): boolean {
  try {
    return isMetadataAddress(ipaddr.parse(ip));
  } catch {
    return false;
  }
}

/** A known metadata endpoint: never reachable, in any mode. */
function isMetadataAddress(addr: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  if (METADATA_ADDRESSES.has(addr.toString())) return true;
  if (addr.kind() !== "ipv6") return false;
  const v6 = addr as ipaddr.IPv6;
  return v6.match(METADATA_PREFIX_V6, 32) || v6.match(LOCAL_NAT64_PREFIX, 48);
}

// Ranges a self-hosted deployment may opt in to. Link-local (169.254.0.0/16,
// fe80::/10), carrier-grade NAT, multicast and the rest stay blocked.
const PRIVATE_MODE_RANGES = new Set([
  "unicast",
  "private",
  "loopback",
  "uniqueLocal",
]);

/**
 * Adds RFC1918, unique-local and loopback to the public check; link-local and
 * metadata endpoints stay blocked. Only used when allowPrivate is set.
 */
export function isAllowedInPrivateMode(ip: string): boolean {
  if (isPublicIp(ip)) return true;
  let addr: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    addr = ipaddr.parse(ip);
  } catch {
    return false;
  }
  if (addr.kind() === "ipv6") {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      addr = v6.toIPv4Address();
    } else if (
      v6.parts.slice(0, 6).every((part) => part === 0) &&
      !(v6.parts[6] === 0 && v6.parts[7] === 1)
    ) {
      // IPv4-compatible (::a.b.c.d) is never allowed; ::1 stays loopback.
      return false;
    }
  }
  if (isMetadataAddress(addr)) return false;
  return PRIVATE_MODE_RANGES.has(addr.range());
}

/**
 * Resolves host once and asserts every address is public unicast; returns all
 * answers in resolver order so a caller can try the next on failure.
 * allowPrivate also accepts private, unique-local and loopback; link-local and
 * cloud metadata stay blocked. Throws UnsafeAddressError.
 *
 * A name lookup runs a few at a time and waits at most 8 seconds (an error with
 * code ETIMEDOUT, not UnsafeAddressError; so is EAI_AGAIN from the resolver). `lookupKey` (the organisation id)
 * gives each key its own share; hosts the operator chose pass
 * `OPERATOR_LOOKUPS`. IP literals are never limited.
 */
export async function assertPublicAddresses(
  host: string,
  opts: { allowPrivate?: boolean; lookupKey: string; signal?: AbortSignal },
): Promise<PublicAddress[]> {
  const stripped =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

  let answers: { address: string }[];
  if (ipaddr.isValid(stripped)) {
    // Normalise (e.g. a decimal IPv4 literal) so the pinned address is valid.
    answers = [{ address: ipaddr.parse(stripped).toString() }];
  } else {
    answers = await sharedLookupLimiter()(
      opts.lookupKey,
      () =>
        lookup(stripped, { all: true, verbatim: true }).catch(
          (err: unknown) => {
            // "Try again later" from the resolver is a name that was too slow.
            if ((err as { code?: unknown } | null)?.code === "EAI_AGAIN") {
              throw lookupTimeout();
            }
            throw err;
          },
        ),
      opts.signal,
    );
  }

  if (answers.length === 0) {
    throw new UnsafeAddressError(
      `Refusing to connect: ${host} resolves to no address`,
      "unresolved",
    );
  }

  for (const ans of answers) {
    const allowed = opts.allowPrivate
      ? isAllowedInPrivateMode(ans.address)
      : isPublicIp(ans.address);
    if (!allowed) {
      throw new UnsafeAddressError(
        `Refusing to connect: ${host} resolves to a non-public address`,
        isUnspecified(ans.address) ? "unresolved" : "non_public",
      );
    }
  }

  return answers.map((ans) => ({
    address: ans.address,
    family: isIP(ans.address) as 4 | 6,
  }));
}

/** Like `assertPublicAddresses`, but returns only the first answer. */
export async function assertPublicAddress(
  host: string,
  opts: { allowPrivate?: boolean; lookupKey: string; signal?: AbortSignal },
): Promise<PublicAddress> {
  const [first] = await assertPublicAddresses(host, opts);
  return first;
}
