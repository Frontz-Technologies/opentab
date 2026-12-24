import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { safeFetch } from "@/lib/net-safety/safe-fetch";

// Real local server: counts the TCP connections that two requests to the same
// host and port open.

let server: Server;
let url: string;
let connections = 0;

beforeAll(async () => {
  server = createServer((_req, res) => res.end("ok"));
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

describe("safeFetch connections", () => {
  it("opens a new connection for every request", async () => {
    await safeFetch(url, { lookupKey: "org-1", allowPrivate: true });
    await safeFetch(url, { lookupKey: "org-1", allowPrivate: true });
    expect(connections).toBe(2);
  });
});
