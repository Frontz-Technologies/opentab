import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";

const { lookupMock, requestMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(),
  requestMock: vi.fn(),
}));

vi.mock("node:dns/promises", () => ({ lookup: lookupMock }));
vi.mock("node:https", () => ({ request: requestMock }));

import {
  assertPublicAddress,
  safeFetch,
  UnsafeAddressError,
  SafeFetchError,
} from "@/lib/net-safety";

type FakeReply = {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
};

/** Queue of replies handed out by the mocked https.request, in call order. */
function replyWith(...replies: FakeReply[]) {
  const queue = [...replies];
  requestMock.mockImplementation(
    (_options: unknown, cb: (res: Readable) => void) => {
      const req = new EventEmitter() as EventEmitter & {
        end: (body?: unknown) => void;
      };
      req.end = () => {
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
    },
  );
}

function dnsAnswers(...addresses: string[]) {
  lookupMock.mockResolvedValue(
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    })),
  );
}

beforeEach(() => {
  lookupMock.mockReset();
  requestMock.mockReset();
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
    await expect(assertPublicAddress("files.example.com")).rejects.toThrow(
      UnsafeAddressError,
    );
  });

  it("rejects when only one of several DNS answers is private", async () => {
    dnsAnswers("93.184.216.34", "10.0.0.8");
    await expect(assertPublicAddress("files.example.com")).rejects.toThrow(
      UnsafeAddressError,
    );
  });

  it("rejects private IP literals without a DNS lookup", async () => {
    await expect(assertPublicAddress("127.0.0.1")).rejects.toThrow(
      UnsafeAddressError,
    );
    await expect(assertPublicAddress("[::1]")).rejects.toThrow(
      UnsafeAddressError,
    );
    await expect(assertPublicAddress("2130706433")).rejects.toThrow(
      UnsafeAddressError,
    );
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it("returns a normalised address for a public IP literal", async () => {
    await expect(assertPublicAddress("134744072")).resolves.toEqual({
      address: "8.8.8.8",
      family: 4,
    });
  });

  it("rejects a host with no DNS answers", async () => {
    lookupMock.mockResolvedValue([]);
    await expect(assertPublicAddress("files.example.com")).rejects.toThrow(
      UnsafeAddressError,
    );
  });

  it("returns the first address when every answer is public", async () => {
    dnsAnswers("93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946");
    await expect(assertPublicAddress("files.example.com")).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
  });
});

describe("safeFetch", () => {
  it("refuses non-https URLs before any DNS or network call", async () => {
    await expect(safeFetch("http://files.example.com/a")).rejects.toThrow(
      SafeFetchError,
    );
    expect(lookupMock).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses URLs with credentials", async () => {
    await expect(
      safeFetch("https://user:secret@files.example.com/a"),
    ).rejects.toThrow("credentials");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses a hostname that resolves to a private address", async () => {
    dnsAnswers("10.0.0.5");
    await expect(safeFetch("https://files.example.com/a")).rejects.toThrow(
      UnsafeAddressError,
    );
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("refuses a metadata IP literal", async () => {
    await expect(
      safeFetch("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow(UnsafeAddressError);
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("pins the validated address and keeps the TLS server name", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({ status: 200, body: "ok" });

    const res = await safeFetch("https://files.example.com/a?x=1");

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

    const res = await safeFetch("https://files.example.com/a");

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

    await expect(safeFetch("https://files.example.com/a")).rejects.toThrow(
      UnsafeAddressError,
    );
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a metadata IP literal", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({
      status: 302,
      headers: { location: "https://169.254.169.254/latest/meta-data" },
    });

    await expect(safeFetch("https://files.example.com/a")).rejects.toThrow(
      UnsafeAddressError,
    );
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect downgrade to http", async () => {
    dnsAnswers("93.184.216.34");
    replyWith({
      status: 301,
      headers: { location: "http://files.example.com/plain" },
    });

    await expect(safeFetch("https://files.example.com/a")).rejects.toThrow(
      "https",
    );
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
        safeFetch("https://files.example.com/a", { allowedPorts: [443] }),
      ).rejects.toThrow("port");
      expect(requestMock).toHaveBeenCalledTimes(1);
      expect(lookupMock).toHaveBeenCalledTimes(1);
    });

    it("refuses a first URL on a port that is not listed", async () => {
      await expect(
        safeFetch("https://files.example.com:8443/a", { allowedPorts: [443] }),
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
        allowedPorts: [443],
      });
      expect(res.body.toString()).toBe("final");
    });

    it("keeps any port allowed when the option is not given", async () => {
      dnsAnswers("93.184.216.34");
      replyWith({ status: 200, body: "ok" });
      const res = await safeFetch("https://files.example.com:8443/a");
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
    const ok = await safeFetch("https://files.example.com/a");
    expect(ok.body.toString()).toBe("done");

    requestMock.mockReset();
    replyWith(hop(1), hop(2), hop(3), hop(4), hop(5), hop(6), {
      status: 200,
    });
    await expect(safeFetch("https://files.example.com/a")).rejects.toThrow(
      "Too many redirects",
    );
  });

  it("does not let callers raise the redirect limit above 5", async () => {
    dnsAnswers("93.184.216.34");
    const hop = (n: number): FakeReply => ({
      status: 302,
      headers: { location: `https://files.example.com/r${n}` },
    });
    replyWith(hop(1), hop(2), hop(3), hop(4), hop(5), hop(6), { status: 200 });

    await expect(
      safeFetch("https://files.example.com/a", { maxRedirects: 50 }),
    ).rejects.toThrow("Too many redirects");
  });

  it("drops credentials headers when a redirect changes origin", async () => {
    dnsAnswers("93.184.216.34");
    replyWith(
      { status: 302, headers: { location: "https://cdn.example.com/b" } },
      { status: 200, body: "x" },
    );

    await safeFetch("https://files.example.com/a", {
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
      safeFetch("https://files.example.com/a", { maxBytes: 10 }),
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
      safeFetch("https://files.example.com/a", { maxBytes: 10 }),
    ).rejects.toThrow("Response too large");
  });

  it("times out when the DNS lookup never resolves", async () => {
    lookupMock.mockReturnValue(new Promise(() => {}));

    await expect(
      safeFetch("https://files.example.com/a", { timeoutMs: 20 }),
    ).rejects.toThrow("timed out");
    expect(requestMock).not.toHaveBeenCalled();
  });

  it("times out when a redirect hop's DNS lookup never resolves", async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockReturnValueOnce(new Promise(() => {}));
    replyWith({
      status: 302,
      headers: { location: "https://cdn.example.com/b" },
    });

    await expect(
      safeFetch("https://files.example.com/a", { timeoutMs: 50 }),
    ).rejects.toThrow("timed out");
    expect(requestMock).toHaveBeenCalledTimes(1);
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
      safeFetch("https://files.example.com/a", { timeoutMs: 20 }),
    ).rejects.toThrow("timed out");
  });
});
