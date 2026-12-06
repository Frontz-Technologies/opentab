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

/**
 * Resolves `host` (IP literal or DNS name) and asserts that **all** resulting
 * addresses are public unicast. Returns the first answer.
 *
 * With `allowPrivate` the range check is skipped (the host still has to
 * resolve), for deployments that opt in to private endpoints.
 *
 * @throws {UnsafeAddressError} if the host resolves to zero addresses or any
 *   address is not a public unicast IP.
 */
export async function assertPublicAddress(
  host: string,
  opts: { allowPrivate?: boolean } = {},
): Promise<PublicAddress> {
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
    if (!opts.allowPrivate && !isPublicIp(ans.address)) {
      throw new UnsafeAddressError(
        `Refusing to connect: ${host} resolves to a non-public address`,
      );
    }
  }

  const first = answers[0];
  return { address: first.address, family: isIP(first.address) as 4 | 6 };
}
