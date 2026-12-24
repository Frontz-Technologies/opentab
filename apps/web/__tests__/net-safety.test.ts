import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

const { lookupMock, requestMock, httpRequestMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(),
  requestMock: vi.fn(),
  httpRequestMock: vi.fn(),
}));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("node:https", () => ({ request: requestMock }));
vi.mock("node:http", () => ({ request: httpRequestMock }));

import {
  assertPublicAddress,
  safeFetch,
  safeFetchStream,
  UnsafeAddressError,
  SafeFetchError,
} from "@/lib/net-safety";

type FakeReply = {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
};

/** Bodies passed to `req.end(...)`, in call order. */
const endBodies: unknown[] = [];

/** Queue of replies handed out by the mocked https.request, in call order. */
function replyWith(...replies: FakeReply[]) {
  replyOn(requestMock, ...replies);
}

function replyOn(mock: typeof requestMock, ...replies: FakeReply[]) {
  const queue = [...replies];
  mock.mockImplementation((_options: unknown, cb: (res: Readable) => void) => {
    const req = new EventEmitter() as EventEmitter & {
      end: (body?: unknown) => void;
    };
    req.end = (body?: unknown) => {
      endBodies.push(body);
      const reply = queue.shift();
      if (!reply) {
        req.emit("error", new Error("no reply queued"));
        return;
      }
      const res = Readable.from(
        reply.body === undefined ? [] : [Buffer.from(reply.body)],
      ) as Readable & {
        statusCode: number;
        headers: Record<string, string>;
      };
      res.statusCode = reply.status;
      res.headers = reply.headers ?? {};
      cb(res);
    };
    return req;
  });
}

function dnsAnswers(...addresses: string[]) {
  lookupMock.mockResolvedValue(
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    })),
  );
}

/** A lookup that answers only when the test calls `settle`. */
function pendingLookup() {
  let settle: () => void = () => {};
  const promise = new Promise((resolve) => {
    settle = () => resolve([{ address: "93.184.216.34", family: 4 }]);
  });
  return { promise, settle };
}

beforeEach(() => {
  lookupMock.mockReset();
  requestMock.mockReset();
  httpRequestMock.mockReset();
  endBodies.length = 0;
});

describe("assertPublicAddress", () => {
  it.each([
    ["loopback", "127.0.0.1"],
    ["RFC1918 10/8", "10.0.0.5"],
    ["RFC1918 172.16/12", "172.16.4.1"],
    ["RFC1918 192.168/16", "192.168.1.10"],
    ["link-local", "169.254.1.1"],
    ["cloud metadata", "169.254.169.254"],
    ["carrier-grade NAT", "100.64.0.1"],
    ["unspecified", "0.0.0.0"],
    ["multicast", "224.0.0.1"],
    ["IPv6 loopback", "::1"],
    ["IPv6 link-local", "fe80::1"],
    ["IPv6 unique local", "fd00::1"],
    ["IPv6 metadata endpoint", "fd00:ec2::254"],
    ["IPv4-compatible IPv6", "::7f00:1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped metadata", "::ffff:169.254.169.254"],
    ["IPv4-mapped RFC1918", "::ffff:10.1.2.3"],
  ])("rejects a DNS answer in the %s range", async (_name, address) => {
    dnsAnswers(address);
    await expect(
      assertPublicAddress("files.example.com", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
  });

  it("rejects when only one of several DNS answers is private", async () => {
    dnsAnswers("93.184.216.34", "10.0.0.8");
    await expect(
      assertPublicAddress("files.example.com", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
  });

  it("rejects private IP literals without a DNS lookup", async () => {
    await expect(
      assertPublicAddress("127.0.0.1", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    await expect(
      assertPublicAddress("[::1]", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    await expect(
      assertPublicAddress("2130706433", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("returns a normalised address for a public IP literal", async () => {
    await expect(
      assertPublicAddress("134744072", { lookupKey: "org-1" }),
    ).resolves.toEqual({
      address: "8.8.8.8",
      family: 4,
    });
  });

  it("rejects a host with no DNS answers", async () => {
    lookupMock.mockResolvedValue([]);
    await expect(
      assertPublicAddress("files.example.com", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
  });

  it("returns the first address when every answer is public", async () => {
    dnsAnswers("93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946");
    await expect(
      assertPublicAddress("files.example.com", { lookupKey: "org-1" }),
    ).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
  });
});

describe("safeFetch", () => {
  it("refuses non-https URLs before any DNS or network call", async () => {
    await expect(
      safeFetch("http://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow(SafeFetchError);
    expect(lookupMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses URLs with credentials", async () => {
    await expect(
      safeFetch("https://user:secret@files.example.com/a", {
        lookupKey: "org-1",
      }),
    ).rejects.toThrow("credentials");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses a hostname that resolves to a private address", async () => {
    dnsAnswers("10.0.0.5");
    await expect(
      safeFetch("https://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses a metadata IP literal", async () => {
    await expect(
      safeFetch("https://169.254.169.254/latest/meta-data", {
        lookupKey: "org-1",
      }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("pins the validated address and keeps the TLS server name", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, body: "ok" });

    const res = await safeFetch("https://files.example.com/a?x=1", {
      lookupKey: "org-1",
    });

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("ok");
    const options = requestMock.mock.calls[0][0];
    expect(options.hostname).toBe("files.example.com");
    expect(options.servername).toBe("files.example.com");
    expect(options.path).toBe("/a?x=1");

    const pinned = vi.fn();
    options.lookup("files.example.com", {}, pinned);
    expect(pinned).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    const pinnedAll = vi.fn();
    options.lookup("files.example.com", { all: true }, pinnedAll);
    expect(pinnedAll).toHaveBeenCalledWith(null, [
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  it("follows a redirect to another public host", async () => {
    dnsAnswers("93.184.216.34");
    replyWith(
      { status: 302, headers: { location: "https://cdn.example.com/b" } },
      { status: 200, body: "final" },
    );

    const res = await safeFetch("https://files.example.com/a", {
      lookupKey: "org-1",
    });

    expect(res.body.toString()).toBe("final");
    expect(res.url).toBe("https://cdn.example.com/b");
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect whose target resolves to a private address", async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValueOnce([{ address: "192.168.0.7", family: 4 }]);
    replyWith({
      status: 302,
      headers: { location: "https://internal.example.com/b" },
    });

    await expect(
      safeFetch("https://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a metadata IP literal", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({
      status: 302,
      headers: { location: "https://169.254.169.254/latest/meta-data" },
    });

    await expect(
      safeFetch("https://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect downgrade to http", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({
      status: 301,
      headers: { location: "http://files.example.com/plain" },
    });

    await expect(
      safeFetch("https://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow("https");
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  describe("allowedPorts", () => {
    it("refuses a redirect to a listed-out port before connecting to it", async () => {
      dnsAnswers("93.184.216.34");
      replyWith(
        {
          status: 302,
          headers: { location: "https://cdn.example.com:8443/b" },
        },
        { status: 200, body: "never" },
      );

      await expect(
        safeFetch("https://files.example.com/a", {
          lookupKey: "org-1",
          allowedPorts: [443],
        }),
      ).rejects.toThrow("port");
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(lookupMock).toHaveBeenCalledTimes(1);
    });

    it("refuses a first URL on a port that is not listed", async () => {
      await expect(
        safeFetch("https://files.example.com:8443/a", {
          lookupKey: "org-1",
          allowedPorts: [443],
        }),
      ).rejects.toThrow("port");
      expect(lookupMock).not.toHaveBeenCalled();
      expect(requestMock).not.toHaveBeenCalled();
    });

    it("treats a URL with no port as 443 and follows a redirect to 443", async () => {
      dnsAnswers("93.184.216.34");
      replyWith(
        {
          status: 302,
          headers: { location: "https://cdn.example.com:443/b" },
        },
        { status: 200, body: "final" },
      );

      const res = await safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        allowedPorts: [443],
      });
      expect(res.body.toString()).toBe("final");
    });

    it("keeps any port allowed when the option is not given", async () => {
      dnsAnswers("93.184.216.34");
      replyWith({ status: 200, body: "ok" });
      const res = await safeFetch("https://files.example.com:8443/a", {
        lookupKey: "org-1",
      });
      expect(res.status).toBe(200);
    });
  });

  it("allows 5 redirects and refuses a sixth", async () => {
    dnsAnswers("93.184.216.34");
    const hop = (n: number): FakeReply => ({
      status: 302,
      headers: { location: `https://files.example.com/r${n}` },
    });

    replyWith(hop(1), hop(2), hop(3), hop(4), hop(5), {
      status: 200,
      body: "done",
    });
    const ok = await safeFetch("https://files.example.com/a", {
      lookupKey: "org-1",
    });
    expect(ok.body.toString()).toBe("done");

    requestMock.mockReset();
    replyWith(hop(1), hop(2), hop(3), hop(4), hop(5), hop(6), {
      status: 200,
    });
    await expect(
      safeFetch("https://files.example.com/a", { lookupKey: "org-1" }),
    ).rejects.toThrow("Too many redirects");
  });

  it("does not let callers raise the redirect limit above 5", async () => {
    dnsAnswers("93.184.216.34");
    const hop = (n: number): FakeReply => ({
      status: 302,
      headers: { location: `https://files.example.com/r${n}` },
    });
    replyWith(hop(1), hop(2), hop(3), hop(4), hop(5), hop(6), { status: 200 });

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        maxRedirects: 50,
      }),
    ).rejects.toThrow("Too many redirects");
  });

  it("drops credentials headers when a redirect changes origin", async () => {
    dnsAnswers("93.184.216.34");
    replyWith(
      { status: 302, headers: { location: "https://cdn.example.com/b" } },
      { status: 200, body: "x" },
    );

    await safeFetch("https://files.example.com/a", {
      lookupKey: "org-1",
      headers: { Authorization: "Bearer t", Accept: "text/plain" },
    });

    expect(requestMock.mock.calls[0][0].headers.Authorization).toBe("Bearer t");
    const second = requestMock.mock.calls[1][0].headers;
    expect(second.Authorization).toBeUndefined();
    expect(second.Accept).toBe("text/plain");
  });

  it("rejects a response larger than maxBytes", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, body: "x".repeat(50) });

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        maxBytes: 10,
      }),
    ).rejects.toThrow("Response too large");
  });

  it("rejects early when content-length exceeds maxBytes", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({
      status: 200,
      headers: { "content-length": "999" },
      body: "small",
    });

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        maxBytes: 10,
      }),
    ).rejects.toThrow("Response too large");
  });

  it("times out when the DNS lookup never resolves", async () => {
    // A lookup keeps its slot until it ends: end this one when the test is done.
    const pending = pendingLookup();
    lookupMock.mockReturnValue(pending.promise);

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        timeoutMs: 20,
      }),
    ).rejects.toThrow("timed out");
    expect(requestMock).not.toHaveBeenCalled();
    pending.settle();
  });

  it("times out when a redirect hop's DNS lookup never resolves", async () => {
    const pending = pendingLookup();
    lookupMock
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockReturnValueOnce(pending.promise);
    replyWith({
      status: 302,
      headers: { location: "https://cdn.example.com/b" },
    });

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        timeoutMs: 50,
      }),
    ).rejects.toThrow("timed out");
    expect(requestMock).toHaveBeenCalledTimes(1);
    pending.settle();
  });

  it("times out when the server never answers", async () => {
    dnsAnswers("93.184.216.34");
    requestMock.mockImplementation((options: { signal: AbortSignal }) => {
      const req = new EventEmitter() as EventEmitter & {
        end: () => void;
      };
      req.end = () => {
        options.signal.addEventListener("abort", () =>
          req.emit("error", new Error("aborted")),
        );
      };
      return req;
    });

    await expect(
      safeFetch("https://files.example.com/a", {
        lookupKey: "org-1",
        timeoutMs: 20,
      }),
    ).rejects.toThrow("timed out");
  });
});

describe("safeFetch request options", () => {
  it("sends the method, headers and body it was given", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, body: "ok" });

    await safeFetch("https://api.example.com/v1/chat", {
      lookupKey: "org-1",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });

    const options = requestMock.mock.calls[0][0];
    expect(options.method).toBe("POST");
    expect(options.headers["content-type"]).toBe("application/json");
    expect(endBodies[0]).toBe('{"a":1}');
  });

  it("refuses redirects with maxRedirects: 0", async () => {
    dnsAnswers("93.184.216.34");
    replyWith(
      { status: 302, headers: { location: "https://cdn.example.com/b" } },
      { status: 200, body: "final" },
    );

    await expect(
      safeFetch("https://api.example.com/v1", {
        lookupKey: "org-1",
        maxRedirects: 0,
      }),
    ).rejects.toThrow("Redirects are not allowed");
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("rejects with the caller's own error when its signal aborts", async () => {
    dnsAnswers("93.184.216.34");
    requestMock.mockImplementation((options: { signal: AbortSignal }) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => {
        options.signal.addEventListener("abort", () =>
          req.emit("error", new Error("caller aborted")),
        );
      };
      return req;
    });
    const caller = new AbortController();

    const pending = safeFetch("https://api.example.com/v1", {
      lookupKey: "org-1",
      signal: caller.signal,
      timeoutMs: 5_000,
    });
    setTimeout(() => caller.abort(), 10);

    await expect(pending).rejects.toThrow("caller aborted");
  });

  it("does not resolve DNS or connect when the caller signal is already aborted", async () => {
    dnsAnswers("93.184.216.34");
    const caller = new AbortController();
    caller.abort();

    await expect(
      safeFetch("https://api.example.com/v1", {
        lookupKey: "org-1",
        signal: caller.signal,
      }),
    ).rejects.toThrow();
    expect(requestMock).not.toHaveBeenCalled();
  });
});

describe("safeFetch allowPrivate", () => {
  it("refuses http and private addresses by default", async () => {
    await expect(
      safeFetch("http://127.0.0.1:8080/v1", { lookupKey: "org-1" }),
    ).rejects.toThrow("https");
    await expect(
      safeFetch("https://127.0.0.1/v1", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(httpRequestMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("allows http to a private address, pinned, on the http port", async () => {
    dnsAnswers("192.168.1.20");
    replyOn(httpRequestMock, { status: 200, body: "local" });

    const res = await safeFetch("http://llm.internal:8080/v1/chat", {
      lookupKey: "org-1",
      allowPrivate: true,
    });

    expect(res.body.toString()).toBe("local");
    expect(requestMock).not.toHaveBeenCalled();
    const options = httpRequestMock.mock.calls[0][0];
    expect(options.port).toBe("8080");
    const pinned = vi.fn();
    options.lookup("llm.internal", {}, pinned);
    expect(pinned).toHaveBeenCalledWith(null, "192.168.1.20", 4);
  });

  it("uses port 80 for http without an explicit port", async () => {
    replyOn(httpRequestMock, { status: 200 });

    await safeFetch("http://127.0.0.1/v1", {
      lookupKey: "org-1",
      allowPrivate: true,
    });

    expect(httpRequestMock.mock.calls[0][0].port).toBe(80);
  });

  it("allows https to a private address", async () => {
    replyWith({ status: 200, body: "ok" });

    const res = await safeFetch("https://10.0.0.5/v1", {
      lookupKey: "org-1",
      allowPrivate: true,
    });

    expect(res.status).toBe(200);
  });

  it("still refuses URL credentials", async () => {
    await expect(
      safeFetch("http://user:pw@127.0.0.1/v1", {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).rejects.toThrow("credentials");
  });

  it.each([
    ["link-local IPv4", "169.254.1.1"],
    ["cloud metadata IPv4", "169.254.169.254"],
    ["link-local IPv6", "fe80::1"],
    ["AWS IPv6 metadata", "fd00:ec2::254"],
    ["IPv4-mapped metadata", "::ffff:169.254.169.254"],
    ["IPv4-compatible loopback", "::7f00:1"],
    ["IPv4-compatible metadata", "::a9fe:a9fe"],
    ["carrier-grade NAT (Alibaba metadata range)", "100.100.100.200"],
    ["multicast", "224.0.0.1"],
    ["unspecified", "0.0.0.0"],
  ])("blocks %s even with allowPrivate", async (_name, address) => {
    await expect(
      assertPublicAddress(address, { lookupKey: "org-1", allowPrivate: true }),
    ).rejects.toThrow(UnsafeAddressError);
    dnsAnswers(address);
    await expect(
      assertPublicAddress("llm.internal", {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).rejects.toThrow(UnsafeAddressError);
  });

  it.each([
    ["RFC1918 10/8", "10.0.0.5"],
    ["RFC1918 172.16/12", "172.16.4.1"],
    ["RFC1918 192.168/16", "192.168.1.10"],
    ["loopback", "127.0.0.1"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unique local", "fd00::1"],
    ["IPv4-mapped RFC1918", "::ffff:10.1.2.3"],
  ])("allows %s with allowPrivate", async (_name, address) => {
    const result = await assertPublicAddress(address, {
      lookupKey: "org-1",
      allowPrivate: true,
    });
    expect(result.address).toBeTruthy();
  });

  it("blocks a link-local redirect target in private mode", async () => {
    replyOn(httpRequestMock, {
      status: 302,
      headers: { location: "http://169.254.169.254/latest" },
    });
    await expect(
      safeFetch("http://127.0.0.1:8080/v1", {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).rejects.toThrow(/Redirects|UnsafeAddress|non-public|Too many/);
    expect(httpRequestMock).toHaveBeenCalledTimes(1);
  });

  it("assertPublicAddress skips the range check only when asked", async () => {
    await expect(
      assertPublicAddress("127.0.0.1", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    await expect(
      assertPublicAddress("127.0.0.1", {
        lookupKey: "org-1",
        allowPrivate: true,
      }),
    ).resolves.toEqual({ address: "127.0.0.1", family: 4 });
  });
});

describe("safeFetchStream", () => {
  it("returns the unread response stream", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, headers: { "x-a": "1" }, body: "streamed" });

    const res = await safeFetchStream("https://api.example.com/v1", {
      lookupKey: "org-1",
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(res.headers["x-a"]).toBe("1");
    const chunks: Buffer[] = [];
    for await (const chunk of res.body) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("streamed");
  });

  it("has no size cap", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, body: "x".repeat(20 * 1024 * 1024) });

    const res = await safeFetchStream("https://api.example.com/v1", {
      lookupKey: "org-1",
    });

    let total = 0;
    for await (const chunk of res.body) total += (chunk as Buffer).length;
    expect(total).toBe(20 * 1024 * 1024);
  });

  it("keeps the timeout for the response head only", async () => {
    dnsAnswers("93.184.216.34");
    let signal: AbortSignal | undefined;
    replyWith({ status: 200, body: "late" });
    const inner = requestMock.getMockImplementation()!;
    requestMock.mockImplementation((o: { signal: AbortSignal }, cb: never) => {
      signal = o.signal;
      return inner(o, cb);
    });

    const res = await safeFetchStream("https://api.example.com/v1", {
      lookupKey: "org-1",
      timeoutMs: 20,
    });
    // eslint-disable-next-line no-restricted-syntax -- proves the signal stays un-aborted after the head timeout has passed: no event to await
    await new Promise((r) => setTimeout(r, 60));

    expect(signal?.aborted).toBe(false);
    for await (const chunk of res.body) expect(chunk).toBeDefined();
  });

  it("times out while waiting for the response head", async () => {
    dnsAnswers("93.184.216.34");
    requestMock.mockImplementation((options: { signal: AbortSignal }) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => {
        options.signal.addEventListener("abort", () =>
          req.emit("error", new Error("aborted")),
        );
      };
      return req;
    });

    await expect(
      safeFetchStream("https://api.example.com/v1", {
        lookupKey: "org-1",
        timeoutMs: 20,
      }),
    ).rejects.toThrow("timed out");
  });

  it("refuses private addresses and redirects like safeFetch", async () => {
    dnsAnswers("10.0.0.5");
    await expect(
      safeFetchStream("https://api.example.com/v1", { lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);

    dnsAnswers("93.184.216.34");
    replyWith({
      status: 302,
      headers: { location: "https://cdn.example.com/b" },
    });
    await expect(
      safeFetchStream("https://api.example.com/v1", {
        lookupKey: "org-1",
        maxRedirects: 0,
      }),
    ).rejects.toThrow("Redirects are not allowed");
  });
});
