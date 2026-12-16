import { describe, expect, it } from "vitest";
import {
  buildRevenueWidget,
  buildUnpaidWidget,
} from "../lib/dashboard-widgets/build";

const meta = {
  currency: "EUR",
  timeZone: "Europe/Athens",
  lastSynced: null as string | null,
};

const revenue = (over: Record<string, unknown> = {}) => ({
  total: 1200,
  comparison: {
    start: "2025-01-01",
    end: "2025-07-15",
    total: 800,
    deltaPercent: 50,
  },
  meta,
  ...over,
});

const unpaid = (totals: Record<string, unknown> = {}) => ({
  totals: { outstanding: 3049, overdue: 2149, overdueCount: 4, ...totals },
  meta,
});

describe("buildRevenueWidget", () => {
  it("copies the tool figures", () => {
    expect(buildRevenueWidget(revenue())).toEqual({
      id: "revenue",
      state: "ok",
      currency: "EUR",
      total: 1200,
      comparison: {
        start: "2025-01-01",
        end: "2025-07-15",
        total: 800,
        deltaPercent: 50,
      },
      lastSynced: null,
      timeZone: "Europe/Athens",
    });
  });

  it("keeps a null delta and the last sync time", () => {
    const w = buildRevenueWidget(
      revenue({
        comparison: {
          start: "2025-01-01",
          end: "2025-07-15",
          total: 0,
          deltaPercent: null,
        },
        meta: { ...meta, lastSynced: "2026-07-15T08:00:00.000Z" },
      }),
    );
    expect(w).toMatchObject({
      state: "ok",
      comparison: { deltaPercent: null },
      lastSynced: "2026-07-15T08:00:00.000Z",
    });
  });

  it.each([null, {}, "x", revenue({ total: "12" })])(
    "an unreadable result is an error card (%j)",
    (bad) => {
      expect(buildRevenueWidget(bad)).toEqual({
        id: "revenue",
        state: "error",
      });
    },
  );
});

describe("buildUnpaidWidget", () => {
  it("copies the totals", () => {
    expect(buildUnpaidWidget(unpaid())).toMatchObject({
      id: "unpaid",
      state: "ok",
      outstanding: 3049,
      overdue: 2149,
      overdueCount: 4,
    });
  });

  it("handles nothing overdue", () => {
    expect(
      buildUnpaidWidget(unpaid({ overdue: 0, overdueCount: 0 })),
    ).toMatchObject({ overdue: 0, overdueCount: 0 });
  });

  it.each([undefined, { totals: {} }, unpaid({ outstanding: null })])(
    "an unreadable result is an error card (%j)",
    (bad) => {
      expect(buildUnpaidWidget(bad)).toEqual({ id: "unpaid", state: "error" });
    },
  );
});
