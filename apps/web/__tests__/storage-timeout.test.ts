import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";

// A store that takes a request and never answers.
const server = createServer(() => {});
server.listen(0, "127.0.0.1");
await once(server, "listening");

vi.stubEnv("AWS_MAX_ATTEMPTS", "1");
vi.stubEnv(
  "S3_ENDPOINT",
  `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
);
vi.stubEnv("S3_FORCE_PATH_STYLE", "true");
vi.stubEnv("S3_ACCESS_KEY_ID", "test");
vi.stubEnv("S3_SECRET_ACCESS_KEY", "test");

const { PutObjectCommand } = await import("@aws-sdk/client-s3");
const { s3Client } = await import("@/lib/storage/s3-client");

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

describe("a store that does not answer", () => {
  it("ends the request with a TimeoutError", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const received = once(server, "request");
    const refused = expect(
      s3Client.send(
        new PutObjectCommand({ Bucket: "b", Key: "k", Body: Buffer.from("x") }),
      ),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    await received;
    await vi.advanceTimersByTimeAsync(60_000);
    await refused;
  });
});
