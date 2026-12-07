import { describe, it, expect } from "vitest";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";

// The transport that fetches client documents. Address literals need no DNS,
// so these run offline: a private or special-use address is refused before
// any connection is made.
describe("client document transport", () => {
  it.each([
    "https://127.0.0.1/c.json",
    "https://10.0.0.1/c.json",
    "https://192.168.1.10/c.json",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/c.json",
    "https://[fd00::1]/c.json",
  ])("refuses %s", async (url) => {
    await expect(fetchClientMetadataResource(url)).rejects.toThrow();
  });

  it("refuses a plain http address", async () => {
    await expect(
      fetchClientMetadataResource("http://example.com/c.json"),
    ).rejects.toThrow();
  });
});
