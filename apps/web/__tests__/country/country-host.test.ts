import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostError, type CountryProvider } from "@opentab/country-kit";
import { createCountryHost, type HostDeps } from "@/lib/country/host";

vi.mock("@/lib/country/crypto", () => ({
  decryptConfig: vi.fn((stored: Record<string, unknown>) => ({
    ...stored,
    secret: "plain",
  })),
}));

import { decryptConfig } from "@/lib/country/crypto";

const ORG = "11111111-1111-4111-8111-111111111111";

const provider = {
  code: "ZZ",
  integrations: [
    {
      kind: "zz-sync",
      label: "x",
      publicFields: ["region"],
      outboundHosts: ["Sync.ZZ.example"],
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
    operatorHosts: () => new Set<string>(),
    loadStoredConfig: vi.fn(async () => undefined),
    logger: vi.fn(() => ({ info() {}, warn() {}, error() {} })),
    now: () => new Date("2026-01-01T00:00:00Z"),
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
    const deps = makeDeps({ operatorHosts: () => new Set(["localhost:9000"]) });
    await createCountryHost(provider, deps).fetch("https://sync.zz.example/a");

    const init = vi.mocked(deps.fetch).mock.calls[0][1];
    expect(init.hostAllowed(new URL("https://sync.zz.example/b"))).toBe(true);
    expect(init.hostAllowed(new URL("http://sync.zz.example/b"))).toBe(false);
    expect(init.hostAllowed(new URL("https://evil.example/b"))).toBe(false);
    expect(init.hostAllowed(new URL("http://localhost:9000/b"))).toBe(true);
  });

  it("allows an operator-listed host", async () => {
    const deps = makeDeps({ operatorHosts: () => new Set(["localhost:9000"]) });
    const host = createCountryHost(provider, deps);

    await host.fetch("http://localhost:9000/x");

    expect(deps.fetch).toHaveBeenCalledOnce();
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
});

describe("createCountryHost log and clock", () => {
  it("names the logger after the country", () => {
    const deps = makeDeps();
    createCountryHost(provider, deps).log("sync");
    expect(deps.logger).toHaveBeenCalledWith("country.zz.sync");
  });

  it("returns the injected clock", () => {
    const host = createCountryHost(provider, makeDeps());
    expect(host.now()).toEqual(new Date("2026-01-01T00:00:00Z"));
  });
});

describe("createCountryHost credentials", () => {
  beforeEach(() => {
    vi.mocked(decryptConfig).mockClear();
  });

  it("refuses a kind the package did not declare", async () => {
    const deps = makeDeps();
    const host = createCountryHost(provider, deps);

    await expect(host.credentials.load(ORG, "mydata")).rejects.toMatchObject({
      code: "kind_not_declared",
    });
    expect(deps.loadStoredConfig).not.toHaveBeenCalled();
  });

  it("refuses a non-uuid org id before any query", async () => {
    const deps = makeDeps();
    const host = createCountryHost(provider, deps);

    await expect(
      host.credentials.load("org-1", "zz-sync"),
    ).rejects.toMatchObject({ code: "no_credentials" });
    expect(deps.loadStoredConfig).not.toHaveBeenCalled();
  });

  it("refuses when no credential is stored", async () => {
    const host = createCountryHost(provider, makeDeps());
    await expect(host.credentials.load(ORG, "zz-sync")).rejects.toMatchObject({
      code: "no_credentials",
    });
  });

  it("returns the decrypted config of the declared kind", async () => {
    const deps = makeDeps({
      loadStoredConfig: vi.fn(async () => ({ region: "eu" })),
    });
    const host = createCountryHost(provider, deps);

    const config = await host.credentials.load(ORG, "zz-sync");

    expect(config).toEqual({ region: "eu", secret: "plain" });
    expect(deps.loadStoredConfig).toHaveBeenCalledWith(ORG, "ZZ", "zz-sync");
    expect(decryptConfig).toHaveBeenCalledWith({ region: "eu" }, ["region"]);
  });

  it("refuses when decryption fails", async () => {
    vi.mocked(decryptConfig).mockImplementationOnce(() => {
      throw new Error("bad key");
    });
    const deps = makeDeps({
      loadStoredConfig: vi.fn(async () => ({ region: "eu" })),
    });
    const host = createCountryHost(provider, deps);

    await expect(host.credentials.load(ORG, "zz-sync")).rejects.toMatchObject({
      code: "no_credentials",
    });
  });
});
