import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuthRateLimitStorage, createRateLimit } from "@/lib/rate-limit";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/lib/logging", () => ({
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.setConfig({ testTimeout: 15_000 });

const url = process.env.REDIS_URL;
const run = randomUUID();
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
      // Redis expires the key in real time: poll until the window has passed.
      await expect
        .poll(() => l.consume(key), { timeout: 4000, interval: 100 })
        .toMatchObject({ ok: true });
    });

    it("still refuses inside the window", async () => {
      const l = createRateLimit({
        name: `inside-${run}`,
        ...rule,
        redis: redisA,
      });
      const key = `k-${run}`;
      for (let i = 0; i < 3; i++) await l.consume(key);
      const res = await l.consume(key);
      expect(res).toMatchObject({ ok: false, unavailable: false });
      if (!res.ok)
        expect(res.retryAfterSec).toBeLessThanOrEqual(rule.windowSec);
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
      const a = createAuthRateLimitStorage({ secret: "s", redis: redisA });
      const b = createAuthRateLimitStorage({ secret: "s", redis: redisB });
      for (let i = 0; i < 3; i++) {
        expect((await (i % 2 ? b : a).consume(key, rule)).allowed).toBe(true);
      }
      const refused = await a.consume(key, rule);
      expect(refused.allowed).toBe(false);
      expect(refused.retryAfter).toBeGreaterThanOrEqual(1);
    });

    it("keeps no token or IP in the auth keys, and shares the bucket", async () => {
      const secret = `hmac-${run}`;
      const key = `1.2.3.4|/reset-password/SYNTH_TOKEN_${run}`;
      const a = createAuthRateLimitStorage({ secret, redis: redisA });
      const b = createAuthRateLimitStorage({ secret, redis: redisB });
      const rule = { window: 30, max: 2 };
      expect((await a.consume(key, rule)).allowed).toBe(true);
      expect((await b.consume(key, rule)).allowed).toBe(true);
      expect((await a.consume(key, rule)).allowed).toBe(false);
      const keys = await redisA.keys("rl:auth:*");
      expect(keys.length).toBeGreaterThan(0);
      for (const k of keys) {
        expect(k).not.toContain("SYNTH_TOKEN");
        expect(k).not.toContain("1.2.3.4");
        expect(k).not.toContain("reset-password");
      }
    });

    it("limits a non-credential auth path while the store is up", async () => {
      const storage = createAuthRateLimitStorage({
        secret: "s",
        redis: redisA,
      });
      const key = `ip-${run}|/get-session`;
      const rule = { window: 10, max: 2 };
      await storage.consume(key, rule);
      await storage.consume(key, rule);
      expect((await storage.consume(key, rule)).allowed).toBe(false);
    });

    it("caps what a long-window boundary lets through", async () => {
      const burst = { points: 2, windowSec: 2 };
      const l = createRateLimit({
        name: `burst-${run}`,
        points: 4,
        windowSec: 3,
        burst,
        redis: redisA,
      });
      const key = `k-${run}`;
      const flood = async () => {
        let allowed = 0;
        for (let i = 0; i < 10; i++) if ((await l.consume(key)).ok) allowed++;
        return allowed;
      };
      const start = Date.now();
      const until = (ms: number) =>
        expect
          .poll(() => Date.now() >= start + ms, { timeout: 5000, interval: 20 })
          .toBe(true);
      expect(await flood()).toBe(2);
      await until(2500);
      const beforeBoundary = await flood();
      // The long window ends at about 3000 ms and the burst window is still
      // spent: a long-window limit alone would let 4 more through here.
      await until(3500);
      const afterBoundary = await flood();
      expect(beforeBoundary + afterBoundary).toBeLessThanOrEqual(burst.points);
    });

    it("warns once per outage, and again for the next one", async () => {
      const down = new IORedis("redis://127.0.0.1:1", {
        enableOfflineQueue: false,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      down.on("error", () => {});
      try {
        const mk = (redis: IORedis) =>
          createRateLimit({ name: `warn-${run}`, ...rule, redis });
        const refused = mk(down);
        const live = mk(redisA);
        const outageWarnings = () =>
          warn.mock.calls.filter(([m]) => m === "rate_limit.store_unavailable")
            .length;
        warn.mockClear();
        for (let i = 0; i < 5; i++) await refused.consume(`k-${run}`);
        expect(outageWarnings()).toBe(1);
        expect((await live.consume(`k-${run}`)).ok).toBe(true);
        await refused.consume(`k-${run}`);
        expect(outageWarnings()).toBe(2);
      } finally {
        down.disconnect();
      }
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
