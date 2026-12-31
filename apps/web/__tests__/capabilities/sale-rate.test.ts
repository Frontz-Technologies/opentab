import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import { getSaleRate } from "@/lib/capabilities/areas/sale-form";
import { documentArea } from "@/lib/capabilities/areas/documents/factory";
import { getFxRate } from "@/lib/fx";
import { ctxFor } from "../helpers/capability-fixtures";

vi.mock("@/lib/fx", async (original) => ({
  ...(await original<typeof import("@/lib/fx")>()),
  getFxRate: vi.fn(),
}));

const run = createExecutor(
  defineRegistry(documentArea.entities, [getSaleRate]),
);
const ask = (role: "owner" | "accountant" = "owner") =>
  run(
    "get_sale_rate",
    { currency: "USD", date: "2026-12-01" },
    ctxFor({} as never, { role }),
  );

beforeEach(() => vi.mocked(getFxRate).mockReset());

describe("get_sale_rate", () => {
  it("gives the day's rate against the company's currency", async () => {
    vi.mocked(getFxRate).mockResolvedValue({
      kind: "Hit",
      value: { rate: 0.92 },
    } as never);
    expect(await ask()).toEqual({ ok: true, data: { rate: "0.92000000" } });
    expect(getFxRate).toHaveBeenCalledWith(
      new Date("2026-12-01T00:00:00Z"),
      "USD",
      "EUR",
    );
  });

  it("says that no rate is known", async () => {
    vi.mocked(getFxRate).mockResolvedValue({ kind: "Miss" } as never);
    expect(await ask()).toMatchObject({
      ok: false,
      error: {
        issues: [{ path: "reason", message: "exchange_rate_required" }],
      },
    });
  });

  it("refuses a reader before any lookup", async () => {
    expect(await ask("accountant")).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(getFxRate).not.toHaveBeenCalled();
  });
});
