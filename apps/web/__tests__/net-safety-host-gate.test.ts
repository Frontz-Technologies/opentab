import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { m } = vi.hoisted(() => ({
  m: { https: vi.fn(), dns: new Map<string, string[]>() },
}));

vi.mock("node:https", () => ({ request: m.https }));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn(async (host: string) =>
    (m.dns.get(host) ?? []).map((address) => ({ address, family: 4 })),
  ),
}));

const { safeFetch, SafeFetchError } = await import("@/lib/net-safety");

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

function answerWith(...responses: ReturnType<typeof response>[]) {
  m.https.mockImplementation((_opts: unknown, cb: (res: unknown) => void) =>
    Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => cb(responses.shift())),
    }),
  );
}

const onlyA = (url: URL) =>
  url.hostname === "a.test" || url.hostname === "b.test";

beforeEach(() => {
  m.https.mockReset();
  m.dns.clear();
  for (const [host, ip] of [
    ["a.test", "93.184.216.34"],
    ["b.test", "93.184.216.35"],
    ["evil.test", "93.184.216.36"],
  ]) {
    m.dns.set(host, [ip]);
  }
});

describe("safeFetch hostAllowed", () => {
  it("refuses a redirect from an allowed host to another host", async () => {
    answerWith(response(302, { location: "https://evil.test/x" }));
    await expect(
      safeFetch("https://a.test/start", {
        lookupKey: "org-1",
        hostAllowed: onlyA,
      }),
    ).rejects.toThrow(SafeFetchError);
    expect(m.https).toHaveBeenCalledTimes(1);
  });

  it("follows a redirect between allowed hosts", async () => {
    answerWith(response(302, { location: "https://b.test/y" }), response(200));
    const res = await safeFetch("https://a.test/start", {
      lookupKey: "org-1",
      hostAllowed: onlyA,
    });
    expect(res.status).toBe(200);
    expect(res.url).toBe("https://b.test/y");
  });

  it("refuses a first URL the gate rejects without connecting", async () => {
    await expect(
      safeFetch("https://evil.test/", {
        lookupKey: "org-1",
        hostAllowed: onlyA,
      }),
    ).rejects.toThrow("URL host is not allowed");
    expect(m.https).not.toHaveBeenCalled();
  });
});
