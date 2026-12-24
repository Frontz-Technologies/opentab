import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createPinnedFetch } from "@/lib/ai/pinned-fetch";

// createPinnedFetch against the real safeFetchStream and a local HTTP server
// (private mode is opted in through the env, as a self-hoster would).

const SMALL_CAP = 1024;
let server: Server;
const stalled: ServerResponse[] = [];
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "";
    if (path === "/sse") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const timer = setInterval(() => {
        res.write(`data: ${"x".repeat(512)}\n\n`);
        if (++n === 6) {
          clearInterval(timer);
          res.end("data: [DONE]\n\n");
        }
      }, 5);
    } else if (path === "/drip") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const timer = setInterval(() => res.write("data: x\n\n"), 40);
      res.on("close", () => clearInterval(timer));
    } else if (path === "/big") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("x".repeat(SMALL_CAP * 5));
    } else if (path === "/json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    } else if (path === "/stall") {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"partial":');
      stalled.push(res);
    } else if (path === "/stall-sse") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
    } else if (path === "/redirect") {
      res.writeHead(302, { location: `${base}/json` });
      res.end();
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

afterEach(() => {
  delete process.env.AI_ALLOW_PRIVATE_BASE_URL;
  // End stalled responses so no connection stays open.
  for (const res of stalled.splice(0)) res.destroy();
});

function pinned() {
  process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
  return createPinnedFetch("org-1", {
    idleTimeoutMs: 150,
    maxBufferedBytes: SMALL_CAP,
  });
}

describe("createPinnedFetch with the real safeFetchStream", () => {
  it("returns a small JSON response", async () => {
    const res = await pinned()(`${base}/json`, { method: "POST", body: "{}" });
    expect(await res.json()).toEqual({ ok: true });
  });

  it("streams an event-stream body larger than the buffered cap", async () => {
    const res = await pinned()(`${base}/sse`, {
      method: "POST",
      body: '{"stream":true}',
    });
    const text = await res.text();
    expect(text.length).toBeGreaterThan(SMALL_CAP * 2);
    expect(text).toContain("[DONE]");
  });

  it("finds the stream flag at the end of a multi-MB request body", async () => {
    const big = "A".repeat(5 * 1024 * 1024);
    const res = await pinned()(`${base}/sse`, {
      method: "POST",
      body: JSON.stringify({ image: big, stream: true }),
    });
    expect((await res.text()).length).toBeGreaterThan(SMALL_CAP * 2);
  });

  it("falls back to the smaller caps when the flag is far from both ends", async () => {
    const pad = "A".repeat(2 * 1024 * 1024);
    const res = await pinned()(`${base}/sse`, {
      method: "POST",
      body: JSON.stringify({ pad, stream: true, pad2: pad }),
    });
    await expect(res.text()).rejects.toThrow(/too large/i);
  });

  it("does not trust an event-stream header on a non-streaming request", async () => {
    const res = await pinned()(`${base}/sse`, { method: "POST", body: "{}" });
    await expect(res.text()).rejects.toThrow(/too large/i);
  });

  it("caps a streamed body at the streaming ceiling", async () => {
    process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
    const fetchStream = createPinnedFetch("org-1", {
      idleTimeoutMs: 150,
      maxStreamedBytes: SMALL_CAP * 2,
    });
    const res = await fetchStream(`${base}/sse`, {
      method: "POST",
      body: '{"stream":true}',
    });
    await expect(res.text()).rejects.toThrow(/too large/i);
  });

  it("ends a stream that keeps dripping past the total time limit", async () => {
    process.env.AI_ALLOW_PRIVATE_BASE_URL = "true";
    const fetchStream = createPinnedFetch("org-1", {
      idleTimeoutMs: 150,
      maxStreamedMs: 250,
    });
    const res = await fetchStream(`${base}/drip`, {
      method: "POST",
      body: '{"stream":true}',
    });
    await expect(res.text()).rejects.toThrow(/timed out/i);
  });

  it("aborts a non-streaming body over the cap while it arrives", async () => {
    const res = await pinned()(`${base}/big`, { method: "POST", body: "{}" });
    await expect(res.text()).rejects.toThrow(/too large/i);
  });

  it("fails a body that stalls between chunks", async () => {
    const res = await pinned()(`${base}/stall`, { method: "POST", body: "{}" });
    await expect(res.text()).rejects.toThrow(/stalled|timed out/i);
  });

  it("applies the idle timeout to streamed responses too", async () => {
    const res = await pinned()(`${base}/stall-sse`, {
      method: "POST",
      body: "{}",
    });
    await expect(res.text()).rejects.toThrow(/stalled|timed out/i);
  });

  it("refuses a redirect", async () => {
    await expect(
      pinned()(`${base}/redirect`, { method: "POST", body: "{}" }),
    ).rejects.toThrow(/Redirects are not allowed/);
  });

  it("refuses a private address unless the deployment opts in", async () => {
    await expect(
      createPinnedFetch("org-1")(`${base}/json`, {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow(/https|non-public/i);
  });

  it("refuses a link-local metadata address even in private mode", async () => {
    await expect(
      pinned()("http://169.254.169.254/latest/meta-data", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow(/non-public/i);
  });
});
