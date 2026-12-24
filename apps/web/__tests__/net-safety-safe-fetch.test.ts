import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { m } = vi.hoisted(() => ({ m: { request: vi.fn() } }));

vi.mock("node:https", () => ({ request: m.request }));
vi.mock("@/lib/net-safety/assert-public-address", () => ({
  assertPublicAddresses: vi.fn(async () => [
    { address: "93.184.216.34", family: 4 },
  ]),
}));

const { assertPublicAddresses } =
  await import("@/lib/net-safety/assert-public-address");
const { safeFetch } = await import("@/lib/net-safety/safe-fetch");

function fakeResponse(
  statusCode: number,
  headers: Record<string, string>,
  body: string,
) {
  return {
    statusCode,
    headers,
    destroy: vi.fn(),
    resume: vi.fn(),
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body);
    },
  };
}

/** Each call of `request` answers with the next response in the list. */
function answerWith(...responses: ReturnType<typeof fakeResponse>[]) {
  m.request.mockImplementation((_opts: unknown, cb: (res: unknown) => void) => {
    const req = Object.assign(new EventEmitter(), {
      end: () => queueMicrotask(() => cb(responses.shift())),
    });
    return req;
  });
}

describe("safeFetch", () => {
  beforeEach(() => {
    m.request.mockReset();
  });

  it("closes the connection of a redirect answer instead of reading its body", async () => {
    const redirect = fakeResponse(
      302,
      { location: "https://example.test/next" },
      "moved",
    );
    const final = fakeResponse(200, {}, "ok");
    answerWith(redirect, final);

    const res = await safeFetch("https://example.test/start", {
      lookupKey: "org-1",
    });

    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("ok");
    expect(redirect.destroy).toHaveBeenCalledTimes(1);
    expect(redirect.resume).not.toHaveBeenCalled();
  });

  it("opens one connection per request, each to the address its own check approved", async () => {
    const first = fakeResponse(200, {}, "a");
    const second = fakeResponse(200, {}, "b");
    answerWith(first, second);
    vi.mocked(assertPublicAddresses)
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValueOnce([{ address: "93.184.216.99", family: 4 }]);

    await safeFetch("https://example.test/a", { lookupKey: "org-1" });
    await safeFetch("https://example.test/b", { lookupKey: "org-1" });

    expect(m.request).toHaveBeenCalledTimes(2);
    const connectedTo = m.request.mock.calls.map(([opts]) => {
      expect(opts.agent).toBe(false);
      expect(opts.headers.connection).toBe("keep-alive");
      let address: unknown;
      opts.lookup("example.test", {}, (_e: unknown, a: unknown) => {
        address = a;
      });
      return address;
    });
    expect(connectedTo).toEqual(["93.184.216.34", "93.184.216.99"]);
  });
});
