// Control for inbound-trace.test.ts: the same server without the header strip
// takes the client's trace id. If this stops failing without the strip, the
// real test above proves nothing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_HEADERS,
  CLIENT_TRACE_ID,
  get,
  startServers,
  type TestServers,
} from "./inbound-server";

let servers: TestServers;

beforeAll(async () => {
  servers = await startServers();
  await get(servers.app, CLIENT_HEADERS);
});
afterAll(() => servers.close());

describe("without the strip", () => {
  it("the client's trace id becomes the active trace", () => {
    expect(servers.seen[0].activeTraceId).toBe(CLIENT_TRACE_ID);
  });
});
