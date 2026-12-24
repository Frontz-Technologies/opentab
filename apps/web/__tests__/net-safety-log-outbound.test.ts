import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const { infoMock, warnMock } = vi.hoisted(() => ({
  infoMock: vi.fn(),
  warnMock: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: infoMock,
    warn: warnMock,
    error: vi.fn(),
  }),
}));

import { safeFetch, safeFetchStream, SafeFetchError } from "@/lib/net-safety";
import { logOutbound } from "@/lib/net-safety/log-outbound";

let server: Server;
let port: number;

beforeEach(async () => {
  infoMock.mockClear();
  warnMock.mockClear();
  server = createServer((_req, res) => {
    res.statusCode = 201;
    res.end("hello");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("http.out event", () => {
  it("logs host, method, status and duration, never path or query", async () => {
    await safeFetch(`http://127.0.0.1:${port}/secret/path?token=abc`, {
      lookupKey: "org-1",
      allowPrivate: true,
      method: "POST",
      body: "payload-body",
      headers: { authorization: "Bearer hunter2" },
    });

    expect(infoMock).toHaveBeenCalledTimes(1);
    const [, data] = infoMock.mock.calls[0];
    expect(data).toMatchObject({
      event: "http.out",
      host: `127.0.0.1:${port}`,
      method: "POST",
      status: 201,
    });
    expect(typeof data.durationMs).toBe("number");
    const dump = JSON.stringify(infoMock.mock.calls);
    for (const leak of ["secret", "token=abc", "payload-body", "hunter2"]) {
      expect(dump).not.toContain(leak);
    }
  });

  it("logs the stream variant once the response head arrives", async () => {
    const res = await safeFetchStream(`http://127.0.0.1:${port}/x`, {
      lookupKey: "org-1",
      allowPrivate: true,
    });
    res.body.destroy();
    expect(infoMock.mock.calls[0][1]).toMatchObject({
      event: "http.out",
      method: "GET",
      status: 201,
    });
  });

  it("warns with the error name on failure, without the message", async () => {
    await expect(
      safeFetch("http://example.com/private/path?k=v", { lookupKey: "org-1" }),
    ).rejects.toThrow(SafeFetchError);

    expect(infoMock).not.toHaveBeenCalled();
    expect(warnMock).toHaveBeenCalledTimes(1);
    const [, data] = warnMock.mock.calls[0];
    expect(data).toMatchObject({
      event: "http.out",
      host: "example.com",
      method: "GET",
      errorName: "SafeFetchError",
    });
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain("private");
  });
});

describe("logOutbound", () => {
  it("falls back to host 'invalid' for an unparsable URL", () => {
    logOutbound("not a url", "GET", performance.now(), { status: 200 });
    expect(infoMock.mock.calls[0][1]).toMatchObject({ host: "invalid" });
  });

  it("names a non-Error rejection 'unknown'", () => {
    logOutbound("https://a.example/x", "GET", performance.now(), {
      error: "boom",
    });
    expect(warnMock.mock.calls[0][1]).toMatchObject({ errorName: "unknown" });
  });
});
