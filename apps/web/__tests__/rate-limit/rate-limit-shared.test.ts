import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuthRateLimitStorage, createRateLimit } from "@/lib/rate-limit";

vi.setConfig({ testTimeout: 15_000 });

const url = process.env.REDIS_URL;
const run = randomUUID();
// The window is kept by Redis in real time, so the test has to let it pass.
// eslint-disable-next-line no-restricted-syntax -- waits for a real Redis key to expire
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rule = { points: 3, windowSec: 2 };

describe.skipIf(!process.env.CI && !url)(
  "rate limit against real Redis",
  () => {
    let redisA: IORedis;
    let redisB: IORedis;

    beforeAll(() => {
      redisA = new IORedis(url!, { enableOfflineQueue: false });
      redisB = new IORedis(url!, { enableOfflineQueue: false });
    });

    afterAll(async () => {
      await redisA?.quit();
      await redisB?.quit();
    });

    it("REDIS_URL is set in CI", () => {
      expect(url).toBeTruthy();
    });

    it("shares one limit across instances", async () => {
      const name = `shared-${run}`;
      const key = `k-${run}`;
      const a = createRateLimit({ name, ...rule, redis: redisA });
      const b = createRateLimit({ name, ...rule, redis: redisB });
      expect(await a.consume(key)).toEqual({ ok: true, remaining: 2 });
      expect(await a.consume(key)).toEqual({ ok: true, remaining: 1 });
      expect(await a.consume(key)).toEqual({ ok: true, remaining: 0 });
      const refused = await b.consume(key);
      expect(refused).toMatchObject({ ok: false, unavailable: false });
      if (!refused.ok) expect(refused.retryAfterSec).toBeGreaterThanOrEqual(1);
    });

    it("counts interleaved instances together", async () => {
      const name = `interleave-${run}`;
      const key = `k-${run}`;
      const a = createRateLimit({ name, ...rule, redis: redisA });
      const b = createRateLimit({ name, ...rule, redis: redisB });
      expect(await a.consume(key)).toEqual({ ok: true, remaining: 2 });
      expect(await b.consume(key)).toEqual({ ok: true, remaining: 1 });
      expect(await a.consume(key)).toEqual({ ok: true, remaining: 0 });
      expect((await b.consume(key)).ok).toBe(false);
    });

    it("keeps keys independent", async () => {
      const l = createRateLimit({
        name: `keys-${run}`,
        ...rule,
        redis: redisA,
      });
      for (let i = 0; i < 3; i++) await l.consume(`k1-${run}`);
      expect(await l.consume(`k2-${run}`)).toEqual({ ok: true, remaining: 2 });
    });

    it("keeps names independent", async () => {
      const key = `k-${run}`;
      const n1 = createRateLimit({
        name: `n1-${run}`,
        ...rule,
        redis: redisA,
      });
      const n2 = createRateLimit({
        name: `n2-${run}`,
        ...rule,
        redis: redisA,
      });
      for (let i = 0; i < 3; i++) await n1.consume(key);
      expect(await n2.consume(key)).toEqual({ ok: true, remaining: 2 });
    });

    it("allows again after the window", async () => {
      const l = createRateLimit({
        name: `reset-${run}`,
        ...rule,
        redis: redisA,
      });
      const key = `k-${run}`;
      for (let i = 0; i < 3; i++) await l.consume(key);
      await sleep(2200);
      expect(await l.consume(key)).toEqual({ ok: true, remaining: 2 });
    });

    it("still refuses inside the window", async () => {
      const l = createRateLimit({
        name: `inside-${run}`,
        ...rule,
        redis: redisA,
      });
      const key = `k-${run}`;
      for (let i = 0; i < 3; i++) await l.consume(key);
      await sleep(1000);
      expect((await l.consume(key)).ok).toBe(false);
    });

    it("refuses when the store is down", async () => {
      const down = new IORedis("redis://127.0.0.1:1", {
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      down.on("error", () => {});
      try {
        const l = createRateLimit({
          name: `down-${run}`,
          ...rule,
          redis: down,
        });
        const res = await l.consume(`k-${run}`);
        expect(res).toMatchObject({ ok: false, unavailable: true });
        if (!res.ok) expect(res.retryAfterSec).toBeGreaterThanOrEqual(1);
      } finally {
        down.disconnect();
      }
    });

    it("shares the sign-in limit across instances", async () => {
      const key = `ip-${run}|/sign-in/email`;
      const rule = { window: 10, max: 3 };
      const a = createAuthRateLimitStorage(redisA);
      const b = createAuthRateLimitStorage(redisB);
      for (let i = 0; i < 3; i++) {
        expect((await (i % 2 ? b : a).consume(key, rule)).allowed).toBe(true);
      }
      const refused = await a.consume(key, rule);
      expect(refused.allowed).toBe(false);
      expect(refused.retryAfter).toBeGreaterThanOrEqual(1);
    });

    it("never reports a wait under one second", async () => {
      const l = createRateLimit({
        name: `floor-${run}`,
        ...rule,
        redis: redisA,
      });
      const key = `k-${run}`;
      for (let i = 0; i < 3; i++) await l.consume(key);
      const res = await l.consume(key);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.retryAfterSec).toBeGreaterThanOrEqual(1);
    });
  },
);
