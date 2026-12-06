import ipaddr from "ipaddr.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** Thrown when a hostname resolves to a non-public (private, loopback, etc.) address. */
export class UnsafeAddressError extends Error {
  name = "UnsafeAddressError";
  constructor(message: string) {
    super(message);
  }
}

/** A resolved public IP address with its IP version. */
export interface PublicAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Returns `true` if the given IP string represents a public unicast address.
 * IPv4-mapped IPv6 addresses are unwrapped before the range check.
 * Invalid IP strings return `false`.
 */
export function isPublicIp(ip: string): boolean {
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
  return addr.range() === "unicast";
}

// Cloud metadata endpoints that sit inside ranges private mode would open
// (the AWS IPv6 endpoint is a unique-local address). The IPv4 ones are
// link-local or carrier-grade NAT, which private mode never opens.
const METADATA_ADDRESSES = new Set(["fd00:ec2::254"]);

// Ranges a self-hosted deployment may opt in to. Link-local (169.254.0.0/16,
// fe80::/10), carrier-grade NAT, multicast and the rest stay blocked.
const PRIVATE_MODE_RANGES = new Set([
  "unicast",
  "private",
  "loopback",
  "uniqueLocal",
]);

/**
 * Like `isPublicIp`, but also accepts RFC1918, unique-local and loopback
 * addresses. Link-local ranges and known metadata endpoints are never
 * accepted. Used only when a deployment opts in via `allowPrivate`.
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
  if (METADATA_ADDRESSES.has(addr.toString())) return false;
  return PRIVATE_MODE_RANGES.has(addr.range());
}

/**
 * Resolves `host` (IP literal or DNS name) once and asserts that **all**
 * resulting addresses are public unicast. Returns every answer in resolver
 * order, so a caller can try the next one when a connection fails.
 *
 * With `allowPrivate` private, unique-local and loopback addresses are also
 * accepted, for deployments that opt in to private endpoints. Link-local and
 * cloud metadata addresses stay blocked.
 *
 * @throws {UnsafeAddressError} if the host resolves to zero addresses or any
 *   address is not a public unicast IP.
 */
export async function assertPublicAddresses(
  host: string,
  opts: { allowPrivate?: boolean } = {},
): Promise<PublicAddress[]> {
  const stripped =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

  let answers: { address: string }[];
  if (ipaddr.isValid(stripped)) {
    // Normalise (e.g. a decimal IPv4 literal) so the pinned address is valid.
    answers = [{ address: ipaddr.parse(stripped).toString() }];
  } else {
    answers = await lookup(stripped, { all: true, verbatim: true });
  }

  if (answers.length === 0) {
    throw new UnsafeAddressError(
      `Refusing to connect: ${host} resolves to no address`,
    );
  }

  for (const ans of answers) {
    const allowed = opts.allowPrivate
      ? isAllowedInPrivateMode(ans.address)
      : isPublicIp(ans.address);
    if (!allowed) {
      throw new UnsafeAddressError(
        `Refusing to connect: ${host} resolves to a non-public address`,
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
  opts: { allowPrivate?: boolean } = {},
): Promise<PublicAddress> {
  const [first] = await assertPublicAddresses(host, opts);
  return first;
}
