import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { m } = vi.hoisted(() => ({
  m: {
    http: vi.fn(),
    https: vi.fn(),
    dns: new Map<string, string[]>(),
  },
}));

vi.mock("node:http", () => ({ request: m.http }));
vi.mock("node:https", () => ({ request: m.https }));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (host: string) => {
    const answers = m.dns.get(host);
    if (!answers) throw new Error(`no DNS in test for ${host}`);
    return answers.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  }),
}));

const { safeFetch, SafeFetchError } = await import("@/lib/net-safety");
const { UnsafeAddressError } = await import("@/lib/net-safety");

function response(statusCode: number, headers: Record<string, string> = {}) {
  return {
    statusCode,
    headers,
    destroy: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("ok");
    },
  };
}

/** Both transports answer from one queue; each call records its options. */
function answerWith(...responses: ReturnType<typeof response>[]) {
  const impl = (_opts: unknown, cb: (res: unknown) => void) =>
    Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => cb(responses.shift())),
    });
  m.http.mockImplementation(impl);
  m.https.mockImplementation(impl);
}

const calls = () => [...m.http.mock.calls, ...m.https.mock.calls];

function pinnedAddress(call: unknown[]): string {
  const { lookup } = call[0] as {
    lookup: (h: string, o: object, cb: (e: null, a: string) => void) => void;
  };
  let out = "";
  lookup("x", {}, (_e, address) => (out = address));
  return out;
}

const OPTS = { allowListedHosts: true } as const;

beforeEach(() => {
  m.http.mockReset();
  m.https.mockReset();
  m.dns.clear();
  m.dns.set("fake.test", ["127.0.0.1"]);
  m.dns.set("other.test", ["127.0.0.1"]);
  m.dns.set("public.test", ["93.184.216.34"]);
  m.dns.set("other-public.test", ["93.184.216.35"]);
  m.dns.set("private.test", ["10.0.0.5"]);
  vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test:8081,fake2.test:8082");
  m.dns.set("fake2.test", ["127.0.0.1"]);
});

afterEach(() => vi.unstubAllEnvs());

describe("safeFetch with an allowlist", () => {
  it("reaches a listed host:port over http on a loopback address and pins it", async () => {
    answerWith(response(200));
    const res = await safeFetch("http://fake.test:8081/x", {
      ...OPTS,
      lookupKey: "org-1",
    });
    expect(res.status).toBe(200);
    expect(m.http).toHaveBeenCalledTimes(1);
    expect(pinnedAddress(calls()[0])).toBe("127.0.0.1");
  });

  it("refuses a listed host when the caller did not ask for the allowlist", async () => {
    answerWith(response(200));
    await expect(
      safeFetch("http://fake.test:8081/x", { lookupKey: "org-1" }),
    ).rejects.toThrow("Only https URLs are allowed");
    expect(calls()).toHaveLength(0);
  });

  it("refuses the same host on another port", async () => {
    await expect(
      safeFetch("http://fake.test:8082/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(SafeFetchError);
    expect(calls()).toHaveLength(0);
  });

  it("refuses another host name that resolves to the same address", async () => {
    await expect(
      safeFetch("http://other.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(SafeFetchError);
    expect(calls()).toHaveLength(0);
  });

  it("refuses an https URL on an unlisted private address", async () => {
    await expect(
      safeFetch("https://private.test/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(calls()).toHaveLength(0);
  });

  it("still enforces allowedPorts for a listed host", async () => {
    await expect(
      safeFetch("http://fake.test:8081/x", {
        lookupKey: "org-1",
        ...OPTS,
        allowedPorts: [443],
      }),
    ).rejects.toThrow("URL port is not allowed");
  });

  it("refuses URL credentials on a listed host", async () => {
    await expect(
      safeFetch("http://user:pw@fake.test:8081/x", {
        ...OPTS,
        lookupKey: "org-1",
      }),
    ).rejects.toThrow("URL credentials are not allowed");
  });

  it.each([
    "169.254.169.254",
    "::ffff:169.254.169.254",
    "::169.254.169.254",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b:1::a9fe:a9fe",
    "64:ff9b:1:ffff::1",
    "2002:a9fe:a9fe::1",
    "2001:0:4136:e378:8000:63bf:3f57:fefd",
    "fe80::1",
    "100.100.100.200",
    "fd00:ec2::254",
    "fd00:ec2::23",
    "168.63.129.16",
    "::ffff:168.63.129.16",
    "fd20:ce::254",
    "fd00:c1::a9fe:a9fe",
    "0.0.0.0",
  ])("refuses a listed name that resolves to %s", async (address) => {
    m.dns.set("fake.test", [address]);
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(calls()).toHaveLength(0);
  });

  it("refuses a listed name when one of several answers is metadata", async () => {
    m.dns.set("fake.test", ["127.0.0.1", "169.254.169.254"]);
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(calls()).toHaveLength(0);
  });

  it("reaches a listed host on a private address and pins it", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "private.test:443");
    answerWith(response(200));
    const res = await safeFetch("https://private.test/x", {
      ...OPTS,
      lookupKey: "org-1",
    });
    expect(res.status).toBe(200);
    expect(pinnedAddress(calls()[0])).toBe("10.0.0.5");
  });

  it("refuses a redirect from a listed https host to http", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "private.test:443,private.test:80");
    answerWith(response(302, { location: "http://private.test/y" }));
    await expect(
      safeFetch("https://private.test/x", {
        lookupKey: "org-1",
        ...OPTS,
        maxRedirects: 2,
      }),
    ).rejects.toThrow("https to http");
    expect(m.http).not.toHaveBeenCalled();
  });

  it("counts a URL with no port as 80 for http in the allowedPorts check", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test:80");
    await expect(
      safeFetch("http://fake.test/", {
        lookupKey: "org-1",
        ...OPTS,
        allowedPorts: [443],
      }),
    ).rejects.toThrow("URL port is not allowed");
  });

  it("follows a redirect between two listed hosts", async () => {
    answerWith(
      response(302, { location: "http://fake2.test:8082/y" }),
      response(200),
    );
    const res = await safeFetch("http://fake.test:8081/x", {
      ...OPTS,
      lookupKey: "org-1",
    });
    expect(res.url).toBe("http://fake2.test:8082/y");
    expect(m.http).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect from a public host into a listed host", async () => {
    answerWith(
      response(302, { location: "http://fake.test:8081/x" }),
      response(200),
    );
    await expect(
      safeFetch("https://public.test/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow("Only https URLs are allowed");
    expect(m.http).not.toHaveBeenCalled();
    expect(m.https).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect from a listed host to an unlisted private host", async () => {
    answerWith(
      response(302, { location: "https://private.test/x" }),
      response(200),
    );
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(m.https).not.toHaveBeenCalled();
  });

  it("refuses a redirect from a listed host to plain http on an unlisted host", async () => {
    answerWith(
      response(302, { location: "http://other.test:8081/x" }),
      response(200),
    );
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow("Only https URLs are allowed");
  });

  it("refuses a redirect from a listed host to a listed name that now resolves to metadata", async () => {
    answerWith(
      response(302, { location: "http://fake2.test:8082/y" }),
      response(200),
    );
    m.dns.set("fake2.test", ["169.254.169.254"]);
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow(UnsafeAddressError);
    expect(m.http).toHaveBeenCalledTimes(1);
  });

  it.each(["168.63.129.16", "::ffff:168.63.129.16"])(
    "refuses %s for an ordinary call too",
    async (address) => {
      m.dns.set("public.test", [address]);
      await expect(
        safeFetch("https://public.test/x", { lookupKey: "org-1" }),
      ).rejects.toThrow(UnsafeAddressError);
      expect(calls()).toHaveLength(0);
    },
  );

  it("keeps only safe headers on a cross-origin redirect", async () => {
    answerWith(
      response(302, { location: "https://public.test/y" }),
      response(200),
    );
    await safeFetch("https://other-public.test/x", {
      lookupKey: "org-1",
      headers: {
        Accept: "application/json",
        "User-Agent": "t",
        "Accept-Encoding": "identity",
        "Ocp-Apim-Subscription-Key": "secret",
        "X-Api-Key": "secret",
        Authorization: "Bearer t",
      },
    });
    const [first, second] = m.https.mock.calls.map(({ 0: { headers } }) => {
      const { connection: _kept, ...rest } = headers;
      return rest;
    });
    expect(Object.keys(first).sort()).toEqual([
      "Accept",
      "Accept-Encoding",
      "Authorization",
      "Ocp-Apim-Subscription-Key",
      "User-Agent",
      "X-Api-Key",
    ]);
    expect(Object.keys(second).sort()).toEqual([
      "Accept",
      "Accept-Encoding",
      "User-Agent",
    ]);
  });

  it("keeps every header on a same-origin redirect", async () => {
    answerWith(
      response(302, { location: "https://public.test/y" }),
      response(200),
    );
    await safeFetch("https://public.test/x", {
      lookupKey: "org-1",
      headers: { "X-Api-Key": "secret" },
    });
    expect(m.https.mock.calls[1][0].headers["X-Api-Key"]).toBe("secret");
  });

  it("fails on a malformed allowlist instead of ignoring it", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test");
    await expect(
      safeFetch("http://fake.test:8081/x", { ...OPTS, lookupKey: "org-1" }),
    ).rejects.toThrow("OUTBOUND_ALLOWED_HOSTS");
  });

  it("leaves calls without the flag unchanged when the list is malformed", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test");
    answerWith(response(200));
    const res = await safeFetch("https://public.test/x", {
      lookupKey: "org-1",
    });
    expect(res.status).toBe(200);
  });
});
