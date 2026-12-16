import { describe, it, expect, vi } from "vitest";
import {
  prepareTrace,
  TRACE_RESPONSE_HEADER,
} from "@/lib/logging/trace-headers";

describe("prepareTrace", () => {
  it("strips client trace headers, keeps others, and stamps a fresh traceparent", () => {
    const incoming = new Headers({
      traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
      tracestate: "vendor=x",
      "x-trace-id": "client-chosen",
      cookie: "a=b",
    });

    const { requestHeaders } = prepareTrace(incoming);

    expect(requestHeaders.get("tracestate")).toBeNull();
    expect(requestHeaders.get("x-trace-id")).toBeNull();
    expect(requestHeaders.get("cookie")).toBe("a=b");
    expect(requestHeaders.get("traceparent")).not.toContain(
      "0af7651916cd43dd8448eb211c80319c",
    );
  });

  it("produces a valid 32-hex traceId and well-formed traceparent", () => {
    const { traceId, requestHeaders } = prepareTrace(new Headers());

    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(traceId).not.toBe("0".repeat(32));
    expect(requestHeaders.get("traceparent")).toMatch(
      new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`),
    );
  });

  it("returns a different traceId on each call", () => {
    expect(prepareTrace(new Headers()).traceId).not.toBe(
      prepareTrace(new Headers()).traceId,
    );
  });

  it("does not mutate the input Headers object", () => {
    const incoming = new Headers({ tracestate: "vendor=x" });
    prepareTrace(incoming);
    expect(incoming.get("tracestate")).toBe("vendor=x");
  });

  it("names the response header x-trace-id", () => {
    expect(TRACE_RESPONSE_HEADER).toBe("x-trace-id");
  });

  it("never returns an all-zero id", () => {
    const real = crypto.getRandomValues.bind(crypto);
    let first = true;
    const spy = vi
      .spyOn(crypto, "getRandomValues")
      .mockImplementation((buf) => {
        if (first) {
          first = false;
          (buf as Uint8Array).fill(0);
          return buf;
        }
        return real(buf);
      });
    try {
      expect(prepareTrace(new Headers()).traceId).not.toBe("0".repeat(32));
    } finally {
      spy.mockRestore();
    }
  });
});
