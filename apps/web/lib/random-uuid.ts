// Browser-safe UUID v4. `crypto.randomUUID` only exists in secure contexts
// (HTTPS or localhost), so a self-hosted install reached over plain HTTP on
// a LAN host (e.g. http://homelab:3456) would throw "crypto.randomUUID is
// not a function". `crypto.getRandomValues` works in insecure contexts too,
// so fall back to it and lay out the bytes per RFC 4122 section 4.4.
// Server code can keep using `randomUUID` from node's "crypto".
export function randomUUID(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10xx
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
