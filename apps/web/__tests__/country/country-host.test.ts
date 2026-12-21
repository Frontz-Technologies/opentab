import { describe, expect, it, vi } from "vitest";
import { HostError, type CountryProvider } from "@opentab/country-kit";
import { createCountryHost, type HostDeps } from "@/lib/country/host";

const provider = {
  code: "ZZ",
  integrations: [
    {
      kind: "zz-sync",
      label: "x",
      publicFields: ["region"],
      outboundHosts: ["sync.zz.example"],
    },
  ],
} as unknown as CountryProvider;

function makeDeps(overrides: Partial<HostDeps> = {}): HostDeps {
  return {
    fetch: vi.fn(async () => ({
      status: 200,
      headers: {},
      body: Buffer.from("ok"),
    })),
    isOperatorListed: () => false,
    logger: vi.fn(() => ({
      info() {},
      warn() {},
      error() {},
      time: () => () => {},
    })),
    ...overrides,
  };
}

describe("createCountryHost fetch", () => {
  it("fetches a declared host and returns the body", async () => {
    const deps = makeDeps();
    const host = createCountryHost(provider, deps);

    const res = await host.fetch("https://sync.zz.example/a", {
      method: "GET",
    });

    expect(deps.fetch).toHaveBeenCalledWith(
      "https://sync.zz.example/a",
      expect.objectContaining({ method: "GET", allowListedHosts: true }),
    );
    expect(res.body.toString()).toBe("ok");
  });

  it.each([
    ["an undeclared host", "https://other.example/a"],
    ["http on a declared host", "http://sync.zz.example/a"],
    ["a declared host on another port", "https://sync.zz.example:8443/a"],
    ["an invalid url", "not a url"],
  ])("refuses %s without fetching", async (_name, url) => {
    const deps = makeDeps();
    const host = createCountryHost(provider, deps);

    await expect(host.fetch(url)).rejects.toMatchObject({
      code: "host_not_allowed",
    });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("hands the fetch a gate that also refuses redirect targets", async () => {
    const deps = makeDeps({
      isOperatorListed: (u) => u.host === "localhost:9000",
    });
    await createCountryHost(provider, deps).fetch("https://sync.zz.example/a");

    const init = vi.mocked(deps.fetch).mock.calls[0][1];
    expect(init.hostAllowed(new URL("https://sync.zz.example/b"))).toBe(true);
    expect(init.hostAllowed(new URL("http://sync.zz.example/b"))).toBe(false);
    expect(init.hostAllowed(new URL("https://evil.example/b"))).toBe(false);
    expect(init.hostAllowed(new URL("http://localhost:9000/b"))).toBe(true);
  });

  it("allows an operator-listed host", async () => {
    const deps = makeDeps({
      isOperatorListed: (u) => u.host === "localhost:9000",
    });
    const host = createCountryHost(provider, deps);

    await host.fetch("http://localhost:9000/x");

    expect(deps.fetch).toHaveBeenCalledOnce();
  });

  it("passes maxRedirects through to the fetch", async () => {
    const deps = makeDeps();
    await createCountryHost(provider, deps).fetch("https://sync.zz.example/a", {
      maxRedirects: 0,
    });

    expect(deps.fetch).toHaveBeenCalledWith(
      "https://sync.zz.example/a",
      expect.objectContaining({ maxRedirects: 0 }),
    );
  });

  it("hides the cause of a fetch failure", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async () => {
        throw new Error("boom https://secret");
      }),
    });
    const host = createCountryHost(provider, deps);

    const err = await host
      .fetch("https://sync.zz.example/a")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(HostError);
    expect((err as HostError).code).toBe("fetch_failed");
    expect((err as Error).message).not.toContain("secret");
  });

  it("reports a refused redirect hop as host_not_allowed", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async (_url, init) => {
        expect(init.hostAllowed(new URL("https://evil.example/x"))).toBe(false);
        throw new Error("x");
      }),
    });
    const host = createCountryHost(provider, deps);

    await expect(host.fetch("https://sync.zz.example/a")).rejects.toMatchObject(
      { code: "host_not_allowed" },
    );
  });

  it("passes a HostError from the fetch through", async () => {
    const deps = makeDeps({
      fetch: vi.fn(async () => {
        throw new HostError("timeout");
      }),
    });
    const host = createCountryHost(provider, deps);

    await expect(host.fetch("https://sync.zz.example/a")).rejects.toMatchObject(
      { code: "timeout" },
    );
  });
});

describe("createCountryHost init", () => {
  it("passes only the named init fields to core", async () => {
    const deps = makeDeps();
    const init = {
      method: "POST",
      body: "x",
      maxBytes: 5,
      allowPrivate: true,
      allowedPorts: [22],
      signal: new AbortController().signal,
    } as never;
    await createCountryHost(provider, deps).fetch(
      "https://sync.zz.example/a",
      init,
    );

    const sent = vi.mocked(deps.fetch).mock.calls[0][1] as Record<
      string,
      unknown
    >;
    expect(sent).not.toHaveProperty("allowPrivate");
    expect(sent).not.toHaveProperty("allowedPorts");
    expect(sent).not.toHaveProperty("signal");
    expect(sent).toMatchObject({ method: "POST", body: "x", maxBytes: 5 });
  });
});

describe("createCountryHost log", () => {
  it("names the logger after the country", () => {
    const deps = makeDeps();
    createCountryHost(provider, deps).log("sync");
    expect(deps.logger).toHaveBeenCalledWith("country.zz.sync");
  });
});
