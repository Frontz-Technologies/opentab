import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixture } from "./fixtures/mydata/builders";

const { safeFetchMock, warnMock } = vi.hoisted(() => ({
  safeFetchMock: vi.fn(),
  warnMock: vi.fn(),
}));

vi.mock("@/lib/net-safety", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/net-safety")>()),
  safeFetch: safeFetchMock,
}));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({
    debug: warnMock,
    info: warnMock,
    warn: warnMock,
    error: warnMock,
    time: () => warnMock,
  }),
}));

const { SafeFetchError } = await import("@/lib/net-safety");
const { requestPage, iteratePages } =
  await import("@opentab/country-gr/mydata");
const { MydataInboundError } = await import("@opentab/country-gr/mydata");
const { MyDataClient } = await import("@opentab/country-gr/mydata");
const { mydataTransport } =
  await import("@/lib/country/providers/gr/integrations/mydata/transport");

const KEY = "fictional-subscription-key-123";
const USER = "fictional-user-id";
const config = {
  aadeUserId: USER,
  subscriptionKey: KEY,
  environment: "production" as const,
};
const sandbox = { ...config, environment: "sandbox" as const };

const opts = () => ({
  sleep: vi.fn(async (_ms: number) => undefined),
  now: () => Date.parse("2025-01-01T00:00:00Z"),
  random: () => 0,
});

function ok(name: string, headers: Record<string, string> = {}) {
  return { status: 200, headers, body: fixture(name), url: "" };
}
function status(code: number, headers: Record<string, string> = {}, body = "") {
  return { status: code, headers, body: Buffer.from(body), url: "" };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(MydataInboundError);
    return err as InstanceType<typeof MydataInboundError>;
  }
  throw new Error("expected a MydataInboundError");
}

beforeEach(() => {
  safeFetchMock.mockReset();
  warnMock.mockReset();
});

describe("requestPage: URL and request shape", () => {
  it.each([
    [
      "production",
      "RequestDocs",
      "https://mydatapi.aade.gr/myDATA/RequestDocs?mark=0",
    ],
    [
      "production",
      "RequestTransmittedDocs",
      "https://mydatapi.aade.gr/myDATA/RequestTransmittedDocs?mark=0",
    ],
    [
      "sandbox",
      "RequestDocs",
      "https://mydataapidev.aade.gr/RequestDocs?mark=0",
    ],
    [
      "sandbox",
      "RequestTransmittedDocs",
      "https://mydataapidev.aade.gr/RequestTransmittedDocs?mark=0",
    ],
  ] as const)("%s %s goes to the exact URL by GET", async (env, op, url) => {
    safeFetchMock.mockResolvedValue(ok("empty-requested-doc.xml"));
    await requestPage(
      mydataTransport,
      { ...config, environment: env },
      op,
      { mark: "0" },
      opts(),
    );
    const [calledUrl, init] = safeFetchMock.mock.calls[0];
    expect(calledUrl).toBe(url);
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("sends the headers and the safe-fetch limits", async () => {
    safeFetchMock.mockResolvedValue(ok("empty-requested-doc.xml"));
    await requestPage(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    const init = safeFetchMock.mock.calls[0][1];
    expect(init.headers).toEqual({
      "aade-user-id": USER,
      "ocp-apim-subscription-key": KEY,
      Accept: "text/plain",
    });
    expect(init.maxRedirects).toBe(0);
    expect(init.timeoutMs).toBe(15_000);
    expect(init.maxBytes).toBe(16 * 1024 * 1024);
  });

  it("sets the allowlist flag on the request", async () => {
    safeFetchMock.mockResolvedValue(ok("empty-requested-doc.xml"));
    await requestPage(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    expect(safeFetchMock.mock.calls[0][1].allowListedHosts).toBe(true);
  });

  it("uses MYDATA_API_BASE_URL for both environments when it is set", async () => {
    vi.stubEnv("MYDATA_API_BASE_URL", "http://fake.test:8081/");
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "fake.test:8081");
    safeFetchMock.mockResolvedValue(ok("empty-requested-doc.xml"));
    await requestPage(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    await requestPage(
      mydataTransport,
      sandbox,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    expect(safeFetchMock.mock.calls.map((c) => c[0])).toEqual([
      "http://fake.test:8081/RequestDocs?mark=0",
      "http://fake.test:8081/RequestDocs?mark=0",
    ]);
    vi.unstubAllEnvs();
  });

  it("makes no call when the override is not on the allowlist", async () => {
    vi.stubEnv("MYDATA_API_BASE_URL", "https://other.test");
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "");
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    );
    expect(err.code).toBe("server_error");
    expect(safeFetchMock).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("maps a bad allowlist to a non-retried server_error", async () => {
    const { AllowlistError } = await import("@/lib/net-safety");
    safeFetchMock.mockRejectedValue(new AllowlistError("bad entry"));
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    );
    expect(err.code).toBe("server_error");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it("makes no call for an invalid query or a header-unsafe user id", async () => {
    expect(
      (
        await failure(
          requestPage(mydataTransport, config, "RequestDocs", { mark: "x" }),
        )
      ).code,
    ).toBe("invalid_query");
    const bad = { ...config, aadeUserId: "user\r\nX-Evil: 1" };
    expect(
      (
        await failure(
          requestPage(mydataTransport, bad, "RequestDocs", { mark: "0" }),
        )
      ).code,
    ).toBe("invalid_query");
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("gives invalid_query at once for a lone surrogate in a continuation key", async () => {
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        {
          mark: "0",
          continuation: { nextPartitionKey: "a\ud83d", nextRowKey: "b" },
        },
        opts(),
      ),
    );
    expect(err.code).toBe("invalid_query");
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("fails at once for an unknown environment, without a call or retry", async () => {
    for (const environment of ["staging", "__proto__", "toString", undefined]) {
      const o = opts();
      const err = await failure(
        requestPage(
          mydataTransport,
          { ...config, environment } as never,
          "RequestDocs",
          { mark: "0" },
          o,
        ),
      );
      expect(err.code).toBe("invalid_query");
      expect(o.sleep).not.toHaveBeenCalled();
    }
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("turns an unexpected exception into a MydataInboundError without its text", async () => {
    // Reading the header happens outside the transport try/catch.
    const planted = {
      ...mydataTransport,
      host: {
        ...mydataTransport.host,
        fetch: async () => ({
          status: 200,
          get headers(): never {
            throw new TypeError("PLANTED-BODY-TEXT");
          },
          body: Buffer.from("<x/>"),
        }),
      },
    };
    const err = await failure(
      requestPage(planted, config, "RequestDocs", { mark: "0" }, opts()),
    );
    expect(err.code).toBe("server_error");
    expect(`${err.message}${err.stack}${JSON.stringify(err)}`).not.toContain(
      "PLANTED-BODY-TEXT",
    );
  });

  it("rejects a non-identity content-encoding", async () => {
    safeFetchMock.mockResolvedValue(
      ok("empty-requested-doc.xml", { "content-encoding": "gzip" }),
    );
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    );
    expect(err.code).toBe("unsupported_encoding");
    safeFetchMock.mockResolvedValue(
      ok("empty-requested-doc.xml", { "content-encoding": "identity" }),
    );
    await expect(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    ).resolves.toBeDefined();
  });
});

describe("requestPage: status mapping and retries", () => {
  it.each([
    [401, "auth"],
    [403, "auth"],
    [400, "bad_request"],
    [404, "endpoint_not_found"],
    [302, "redirect"],
  ])("%i is %s and is not retried", async (code, expected) => {
    safeFetchMock.mockResolvedValue(status(code));
    const o = opts();
    const err = await failure(
      requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o),
    );
    expect(err.code).toBe(expected);
    expect(err.status).toBe(code);
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    expect(o.sleep).not.toHaveBeenCalled();
  });

  it.each([500, 502, 503, 504, 429])(
    "%i is retried up to 3 attempts",
    async (code) => {
      safeFetchMock.mockResolvedValue(status(code));
      const o = opts();
      const err = await failure(
        requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o),
      );
      expect(safeFetchMock).toHaveBeenCalledTimes(3);
      expect(o.sleep).toHaveBeenCalledTimes(2);
      expect(err.code).toBe(code === 429 ? "rate_limited" : "server_error");
    },
  );

  it("backs off 1 s then 2 s (no jitter in the test)", async () => {
    safeFetchMock.mockResolvedValue(status(503));
    const o = opts();
    await failure(
      requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o),
    );
    expect(o.sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it("succeeds on a later attempt", async () => {
    safeFetchMock
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(ok("single-invoice-no-list.xml"));
    const page = await requestPage(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    expect(page.invoices).toHaveLength(1);
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries timeouts and network errors", async () => {
    safeFetchMock
      .mockRejectedValueOnce(new SafeFetchError("Request timed out"))
      .mockRejectedValueOnce(new Error("ECONNRESET to 10.0.0.1"))
      .mockResolvedValueOnce(ok("empty-requested-doc.xml"));
    await expect(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    ).resolves.toBeDefined();

    safeFetchMock.mockReset();
    safeFetchMock.mockRejectedValue(new SafeFetchError("Request timed out"));
    expect(
      (
        await failure(
          requestPage(
            mydataTransport,
            config,
            "RequestDocs",
            { mark: "0" },
            opts(),
          ),
        )
      ).code,
    ).toBe("timeout");
    expect(safeFetchMock).toHaveBeenCalledTimes(3);
  });

  it("maps a too-large body and a redirect without retrying", async () => {
    safeFetchMock.mockRejectedValue(new SafeFetchError("Response too large"));
    expect(
      (
        await failure(
          requestPage(
            mydataTransport,
            config,
            "RequestDocs",
            { mark: "0" },
            opts(),
          ),
        )
      ).code,
    ).toBe("too_large");
    safeFetchMock.mockReset();
    safeFetchMock.mockRejectedValue(new SafeFetchError("Too many redirects"));
    expect(
      (
        await failure(
          requestPage(
            mydataTransport,
            config,
            "RequestDocs",
            { mark: "0" },
            opts(),
          ),
        )
      ).code,
    ).toBe("redirect");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
    safeFetchMock.mockReset();
    safeFetchMock.mockRejectedValue(
      new SafeFetchError("Redirects are not allowed"),
    );
    expect(
      (
        await failure(
          requestPage(
            mydataTransport,
            config,
            "RequestDocs",
            { mark: "0" },
            opts(),
          ),
        )
      ).code,
    ).toBe("redirect");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits for Retry-After in seconds and as an HTTP date", async () => {
    safeFetchMock
      .mockResolvedValueOnce(status(429, { "retry-after": "7" }))
      .mockResolvedValueOnce(
        status(503, { "retry-after": "Wed, 01 Jan 2025 00:00:30 GMT" }),
      )
      .mockResolvedValueOnce(ok("empty-requested-doc.xml"));
    const o = opts();
    await requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o);
    expect(o.sleep.mock.calls.map((c) => c[0])).toEqual([7000, 30_000]);
  });

  it("does not wait for a Retry-After above 60 s", async () => {
    safeFetchMock.mockResolvedValue(status(429, { "retry-after": "3600" }));
    const o = opts();
    const err = await failure(
      requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o),
    );
    expect(err.code).toBe("rate_limited");
    expect(err.retryAfterMs).toBe(3_600_000);
    expect(o.sleep).not.toHaveBeenCalled();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it("treats a Retry-After in the past as no wait", async () => {
    safeFetchMock
      .mockResolvedValueOnce(
        status(429, { "retry-after": "Tue, 31 Dec 2024 00:00:00 GMT" }),
      )
      .mockResolvedValueOnce(ok("empty-requested-doc.xml"));
    const o = opts();
    await requestPage(mydataTransport, config, "RequestDocs", { mark: "0" }, o);
    expect(o.sleep.mock.calls.map((c) => c[0])).toEqual([0]);
  });

  it("does not retry a body that fails to parse", async () => {
    safeFetchMock.mockResolvedValue(status(200, {}, "<html>gateway</html>"));
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      ),
    );
    expect(err.code).toBe("invalid_document");
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("requestPage: errors and logs hold no secrets or body", () => {
  const MARKER = "LEAKMARKER-body";

  it("keeps body, URL query, key and user id out of every error and log", async () => {
    const bodies = [
      status(500, {}, `${MARKER} ${KEY} ${USER} 000000007`),
      status(401, {}, `${MARKER} ${KEY}`),
      status(200, {}, `<a>${MARKER}</a>`),
      status(200, {}, `<!DOCTYPE x [<!ENTITY e "${MARKER}">]><x/>`),
    ];
    for (const res of bodies) {
      safeFetchMock.mockReset();
      safeFetchMock.mockResolvedValue(res);
      const err = await failure(
        requestPage(
          mydataTransport,
          config,
          "RequestDocs",
          { mark: "123456" },
          opts(),
        ),
      );
      const surface = [
        err.message,
        String(err),
        JSON.stringify(err),
        err.stack ?? "",
        JSON.stringify(warnMock.mock.calls),
      ].join("\n");
      for (const secret of [
        MARKER,
        KEY,
        USER,
        "000000007",
        "123456",
        "mark=",
      ]) {
        expect(surface).not.toContain(secret);
      }
    }
    safeFetchMock.mockReset();
    safeFetchMock.mockRejectedValue(
      new Error(`connect failed ${KEY} ${MARKER}`),
    );
    const err = await failure(
      requestPage(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "1" },
        opts(),
      ),
    );
    expect(`${err.message}${JSON.stringify(err)}${err.stack}`).not.toContain(
      KEY,
    );
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain(KEY);
  });
});

describe("iteratePages", () => {
  it("yields both pages in order and passes both keys to page 2", async () => {
    safeFetchMock
      .mockResolvedValueOnce(ok("received-page-1.xml"))
      .mockResolvedValueOnce(ok("received-page-2.xml"));
    const pages = [];
    for await (const page of iteratePages(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    )) {
      pages.push(page);
    }
    expect(pages.map((p) => p.invoices.length)).toEqual([1, 2]);
    const second = new URL(safeFetchMock.mock.calls[1][0]);
    expect(second.searchParams.get("mark")).toBe("0");
    expect(second.searchParams.get("nextPartitionKey")).toBe("PK+/=&% 1");
    expect(second.searchParams.get("nextRowKey")).toBe("RK+/=&% 2");
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it("yields one page at a time (the next request waits for the caller)", async () => {
    safeFetchMock.mockResolvedValue(ok("received-page-2.xml"));
    const it = iteratePages(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    );
    expect(safeFetchMock).not.toHaveBeenCalled();
    await it.next();
    expect(safeFetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws pagination_loop when a continuation pair repeats", async () => {
    safeFetchMock.mockImplementation(async () => ok("received-page-1.xml"));
    const seen: unknown[] = [];
    const run = async () => {
      for await (const p of iteratePages(
        mydataTransport,
        config,
        "RequestDocs",
        { mark: "0" },
        opts(),
      )) {
        seen.push(p);
      }
    };
    expect((await failure(run())).code).toBe("pagination_loop");
    // The repeating page is still delivered; the loop is cut right after it.
    expect(seen).toHaveLength(2);
    expect(safeFetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops at maxPages and leaves the last continuation to the caller", async () => {
    let n = 0;
    safeFetchMock.mockImplementation(async () => {
      n++;
      const xml = fixture("received-page-1.xml")
        .toString("utf8")
        .replace("PK+/=&amp;% 1", `PK-${n}`);
      return { status: 200, headers: {}, body: Buffer.from(xml), url: "" };
    });
    const pages = [];
    for await (const p of iteratePages(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      { ...opts(), maxPages: 3 },
    )) {
      pages.push(p);
    }
    expect(pages).toHaveLength(3);
    expect(pages[2].continuation).toEqual({
      nextPartitionKey: "PK-3",
      nextRowKey: "RK+/=&% 2",
    });
  });

  it("accepts a page with a token and no documents", async () => {
    const xml = `<RequestedDoc xmlns="http://www.aade.gr/myDATA/invoice/v1.0"><continuationToken><nextPartitionKey>a</nextPartitionKey><nextRowKey>b</nextRowKey></continuationToken></RequestedDoc>`;
    safeFetchMock
      .mockResolvedValueOnce({
        status: 200,
        headers: {},
        body: Buffer.from(xml),
        url: "",
      })
      .mockResolvedValueOnce(ok("empty-requested-doc.xml"));
    const pages = [];
    for await (const p of iteratePages(
      mydataTransport,
      config,
      "RequestDocs",
      { mark: "0" },
      opts(),
    )) {
      pages.push(p);
    }
    expect(pages).toHaveLength(2);
    expect(pages[0].invoices).toEqual([]);
  });
});

describe("MyDataClient read methods and sandbox base", () => {
  it("requestDocs and requestTransmittedDocs use the fixed read URLs", async () => {
    safeFetchMock.mockResolvedValue(ok("empty-requested-doc.xml"));
    const client = new MyDataClient(sandbox, mydataTransport);
    await client.requestDocs({ mark: "0" });
    await client.requestTransmittedDocs({ mark: "0" });
    expect(safeFetchMock.mock.calls.map((c) => c[0])).toEqual([
      "https://mydataapidev.aade.gr/RequestDocs?mark=0",
      "https://mydataapidev.aade.gr/RequestTransmittedDocs?mark=0",
    ]);
  });

  it("checkCredentials uses the sandbox base without /myDATA", async () => {
    safeFetchMock.mockResolvedValue({
      status: 200,
      headers: {},
      body: Buffer.from(""),
      url: "",
    });
    await new MyDataClient(sandbox, mydataTransport).checkCredentials();
    await new MyDataClient(config, mydataTransport).checkCredentials();
    expect(safeFetchMock.mock.calls.map((c) => c[0])).toEqual([
      "https://mydataapidev.aade.gr/RequestTransmittedDocs?mark=0",
      "https://mydatapi.aade.gr/myDATA/RequestTransmittedDocs?mark=0",
    ]);
  });
});
