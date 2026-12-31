import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
// A socket limit is measured in real time: the pauses below are the thing under test.
// eslint-disable-next-line no-restricted-syntax
import { setTimeout as pause } from "node:timers/promises";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createS3Client, S3_LIMITS } from "@/lib/storage/s3-client";

// Real clients against a local server, with limits short enough to wait out.
const IDLE = 400;
const SHORT = { ...S3_LIMITS, socketTimeout: IDLE };
const servers: Server[] = [];

async function clientOf(answer: RequestListener, limits = SHORT) {
  const server = createServer(answer);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("AWS_MAX_ATTEMPTS", "1");
  vi.stubEnv("S3_ENDPOINT", `http://127.0.0.1:${port}`);
  vi.stubEnv("S3_FORCE_PATH_STYLE", "true");
  vi.stubEnv("S3_ACCESS_KEY_ID", "test");
  vi.stubEnv("S3_SECRET_ACCESS_KEY", "test");
  return createS3Client(limits);
}

afterAll(() => {
  vi.unstubAllEnvs();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

const object = { Bucket: "b", Key: "k" };
const silent: RequestListener = () => {};

/** `parts` chunks with a pause before each, shorter than the idle limit. */
async function* slowly(parts: number) {
  for (let i = 0; i < parts; i++) {
    await pause(IDLE / 4);
    yield Buffer.alloc(1024, "x");
  }
}

/** Sends the first half, waits past the idle limit, sends the rest. */
const halts: RequestListener = async (_request, response) => {
  response.writeHead(200, { "content-length": "4" });
  response.write("ab");
  await pause(IDLE * 2);
  response.end("cd");
};

async function read(client: ReturnType<typeof createS3Client>) {
  const { Body } = await client.send(new GetObjectCommand(object));
  return Body!.transformToString();
}

describe("the limits of a request to the store", () => {
  it("cuts a store that says nothing, at the idle limit", async () => {
    const client = await clientOf(silent);
    await expect(
      client.send(new PutObjectCommand({ ...object, Body: "x" })),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("cuts a request past the ceiling, idle limit or not", async () => {
    const client = await clientOf(silent, {
      ...S3_LIMITS,
      requestTimeout: IDLE,
      socketTimeout: 0,
    });
    await expect(
      client.send(new PutObjectCommand({ ...object, Body: "x" })),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("lets a slow upload that keeps moving finish", async () => {
    const client = await clientOf((request, response) => {
      request.resume();
      request.on("end", () => response.end());
    });
    // Twelve parts take three times the idle limit.
    await expect(
      client.send(
        new PutObjectCommand({
          ...object,
          Body: Readable.from(slowly(12)),
          ContentLength: 12 * 1024,
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("cuts a download that stops, but not with the browser's client", async () => {
    await expect(read(await clientOf(halts))).rejects.toThrow();
    const patient = await clientOf(halts, { ...SHORT, socketTimeout: 0 });
    expect(await read(patient)).toBe("abcd");
  });

  it("keeps the ceiling far above the idle limit", () => {
    expect(S3_LIMITS.requestTimeout).toBeGreaterThanOrEqual(10 * 60_000);
    expect(S3_LIMITS.socketTimeout).toBe(60_000);
  });
});
