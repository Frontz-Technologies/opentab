import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getFxRateWithFallback: vi.fn(),
  isSupportedCurrency: vi.fn(() => true),
  consume: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRateWithFallback: m.getFxRateWithFallback,
}));
vi.mock("@/lib/currency", () => ({
  isSupportedCurrency: m.isSupportedCurrency,
}));
vi.mock("@/lib/rate-limit", () => ({
  fxPreviewRateLimit: { consume: m.consume },
}));

const URL = "http://x/api/fx/preview?date=2026-01-02&from=EUR&to=USD";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/fx/preview", () => {
  it("returns 401 without a session and does not consume", async () => {
    m.getSession.mockResolvedValue(null);
    const { GET } = await import("@/app/api/fx/preview/route");
    const res = await GET(new Request(URL));
    expect(res.status).toBe(401);
    expect(m.consume).not.toHaveBeenCalled();
  });

  it("returns 429 with retry-after when the limit is spent", async () => {
    m.getSession.mockResolvedValue({ user: { id: "u1" } });
    m.consume.mockResolvedValue({
      ok: false,
      unavailable: false,
      retryAfterSec: 7,
    });
    const { GET } = await import("@/app/api/fx/preview/route");
    const res = await GET(new Request(URL));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(m.getFxRateWithFallback).not.toHaveBeenCalled();
  });

  it("returns 503 with retry-after when the store is down", async () => {
    m.getSession.mockResolvedValue({ user: { id: "u1" } });
    m.consume.mockResolvedValue({
      ok: false,
      unavailable: true,
      retryAfterSec: 5,
    });
    const { GET } = await import("@/app/api/fx/preview/route");
    const res = await GET(new Request(URL));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(m.getFxRateWithFallback).not.toHaveBeenCalled();
  });

  it("returns the rate and consumes with the session user id", async () => {
    m.getSession.mockResolvedValue({ user: { id: "u1" } });
    m.consume.mockResolvedValue({ ok: true, remaining: 1 });
    m.getFxRateWithFallback.mockResolvedValue({
      rate: "1.1",
      effectiveDate: new Date("2026-01-02T00:00:00Z"),
      staleFallback: false,
    });
    const { GET } = await import("@/app/api/fx/preview/route");
    const res = await GET(new Request(URL));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      rate: "1.1",
      effectiveDate: "2026-01-02",
      staleFallback: false,
    });
    expect(m.consume).toHaveBeenCalledWith("u1");
  });
});
