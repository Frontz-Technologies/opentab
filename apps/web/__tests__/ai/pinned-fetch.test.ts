import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Readable } from "node:stream";

const { safeFetchStreamMock } = vi.hoisted(() => ({
  safeFetchStreamMock: vi.fn(),
}));

vi.mock("@/lib/net-safety", () => ({ safeFetchStream: safeFetchStreamMock }));

import { createPinnedFetch } from "@/lib/ai/pinned-fetch";

function reply(status: number, body = "", headers = {}) {
  safeFetchStreamMock.mockResolvedValue({
    status,
    headers,
    body: Readable.from(body ? [Buffer.from(body)] : []),
    url: "https://llm.example.com/v1/chat/completions",
  });
}

beforeEach(() => {
  safeFetchStreamMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("createPinnedFetch", () => {
  it("sends POST through safeFetchStream with redirects refused", async () => {
    reply(200, '{"ok":true}', { "content-type": "application/json" });
    const signal = new AbortController().signal;

    const res = await createPinnedFetch("org-1")(
      "https://llm.example.com/v1/chat/completions",
      {
        method: "POST",
        headers: { authorization: "Bearer k", "content-type": "text/plain" },
        body: '{"a":1}',
        signal,
      },
    );

    const [url, opts] = safeFetchStreamMock.mock.calls[0];
    expect(url).toBe("https://llm.example.com/v1/chat/completions");
    expect(opts.method).toBe("POST");
    expect(opts.maxRedirects).toBe(0);
    expect(opts.allowPrivate).toBe(false);
    expect(opts.lookupKey).toBe("org-1");
    expect(opts.signal).toBe(signal);
    expect(opts.body).toBe('{"a":1}');
    expect(opts.headers.authorization).toBe("Bearer k");
    expect(opts.headers["content-length"]).toBe("7");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ ok: true });
  });

  it("passes allowPrivate only when the deployment env opts in", async () => {
    vi.stubEnv("AI_ALLOW_PRIVATE_BASE_URL", "true");
    reply(200, "x");

    await createPinnedFetch("org-1")(
      "http://10.0.0.5:8080/v1/chat/completions",
    );

    expect(safeFetchStreamMock.mock.calls[0][1].allowPrivate).toBe(true);
  });

  it("accepts a URL object and a binary body", async () => {
    reply(200, "x");

    await createPinnedFetch("org-1")(new URL("https://llm.example.com/v1/x"), {
      method: "POST",
      body: new Uint8Array([1, 2, 3]),
    });

    const [url, opts] = safeFetchStreamMock.mock.calls[0];
    expect(url).toBe("https://llm.example.com/v1/x");
    expect(Buffer.isBuffer(opts.body)).toBe(true);
    expect(opts.headers["content-length"]).toBe("3");
  });

  it("rejects methods and body types it cannot send safely", async () => {
    const f = createPinnedFetch("org-1");
    await expect(
      f("https://llm.example.com/v1", { method: "DELETE" }),
    ).rejects.toThrow("method");
    await expect(
      f("https://llm.example.com/v1", {
        method: "POST",
        body: new URLSearchParams("a=1"),
      }),
    ).rejects.toThrow("body");
    expect(safeFetchStreamMock).not.toHaveBeenCalled();
  });

  it("returns a null body for 204 responses", async () => {
    reply(204);

    const res = await createPinnedFetch("org-1")("https://llm.example.com/v1");

    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
  });

  it("lets safeFetchStream errors (private address, redirect) propagate", async () => {
    safeFetchStreamMock.mockRejectedValue(new Error("Too many redirects"));

    await expect(
      createPinnedFetch("org-1")("https://llm.example.com/v1"),
    ).rejects.toThrow("Too many redirects");
  });
});

describe("createPinnedFetch stream limits", () => {
  const limits = { maxBufferedBytes: 4, maxStreamedBytes: 1000 };
  const google = "https://generativelanguage.googleapis.com/v1beta/models/g";

  it("gives the larger caps to Google's stream call, which has no flag in the body", async () => {
    reply(200, "x".repeat(100));
    const res = await createPinnedFetch("org-1", limits)(
      `${google}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        body: '{"contents":[]}',
      },
    );

    await expect(res.text()).resolves.toHaveLength(100);
  });

  it("keeps the smaller caps for Google's call that is not a stream", async () => {
    reply(200, "x".repeat(100));
    const res = await createPinnedFetch("org-1", limits)(
      `${google}:generateContent`,
      {
        method: "POST",
        body: '{"contents":[]}',
      },
    );

    await expect(res.text()).rejects.toThrow();
  });
});
