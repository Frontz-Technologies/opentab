import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }));

// Only DNS is faked: the requests go to a real local server.
vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));

import {
  assertPublicAddresses,
  safeFetch,
  safeFetchStream,
  UnsafeAddressError,
} from "@/lib/net-safety";

let server: Server;
let port: number;
let hits: number;
let status: number;

beforeEach(async () => {
  lookupMock.mockReset();
  hits = 0;
  status = 200;
  server = createServer((_req, res) => {
    hits++;
    res.statusCode = status;
    res.end("hello");
  });
  // IPv4 only, like a server that does not listen on ::1.
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function answers(...addresses: string[]) {
  lookupMock.mockResolvedValue(
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    })),
  );
}

describe("assertPublicAddresses", () => {
  it("returns every answer in order after checking all of them", async () => {
    answers("::1", "127.0.0.1");
    await expect(
      assertPublicAddresses("localhost", {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).resolves.toEqual([
      { address: "::1", family: 6 },
      { address: "127.0.0.1", family: 4 },
    ]);
  });

  it("refuses all when one answer is not allowed", async () => {
    answers("93.184.216.34", "10.0.0.5");
    await expect(
      assertPublicAddresses("mixed.example.com", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
  });
});

describe("safeFetch with several resolved addresses", () => {
  it("falls back to IPv4 when the first answer (::1) refuses the connection", async () => {
    answers("::1", "127.0.0.1");

    const res = await safeFetch(`http://localhost:${port}/v1`, {
      lookupKey: "org-1",
      allowPrivate: true,
      timeoutMs: 5_000,
    });

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("hello");
    expect(hits).toBe(1);
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("works the same through safeFetchStream", async () => {
    answers("::1", "127.0.0.1");

    const res = await safeFetchStream(`http://localhost:${port}/v1`, {
      lookupKey: "org-1",
      allowPrivate: true,
      timeoutMs: 5_000,
    });
    res.body.resume();

    expect(res.status).toBe(200);
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a public and a private answer together before connecting", async () => {
    answers("93.184.216.34", "127.0.0.1");

    await expect(
      safeFetch(`https://mixed.example.com:${port}/v1`, { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(hits).toBe(0);
  });

  it("refuses when a later answer is link-local, even with allowPrivate", async () => {
    answers("127.0.0.1", "169.254.169.254");

    await expect(
      safeFetch(`http://localhost:${port}/v1`, {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(hits).toBe(0);
  });

  it("sends no second request once the first address connected", async () => {
    answers("127.0.0.1", "::1");
    status = 500;

    const res = await safeFetch(`http://localhost:${port}/v1`, {
      lookupKey: "org-1",
      allowPrivate: true,
      timeoutMs: 5_000,
    });

    expect(res.status).toBe(500);
    expect(hits).toBe(1);
    expect(lookupMock).toHaveBeenCalledTimes(1);
  });

  it("rejects when every address refuses the connection", async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    answers("::1", "127.0.0.1");

    await expect(
      safeFetch(`http://localhost:${port}/v1`, {
        lookupKey: "org-1",
        allowPrivate: true,
        timeoutMs: 5_000,
      }),
    ).rejects.toThrow();
  });
});
