// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Scorecard } from "@/lib/documents";

vi.mock("next-intl/server", () => ({
  getTranslations:
    async () => (key: string, values?: Record<string, number>) =>
      values ? `${key}:${Object.values(values).join("/")}` : key,
}));

import { ScorecardSection } from "@/app/(app)/accountant/scorecard-section";

const month = (
  m: string,
  total: number,
  arrived: number,
  inProgress = false,
) => ({
  month: m,
  total,
  arrived,
  share: total === 0 ? null : arrived / total,
  open: 2,
  receivedMissingPdf: 0,
  inProgress,
});

async function show(card: Scorecard) {
  render(await ScorecardSection({ scorecard: card }));
}

afterEach(cleanup);

describe("ScorecardSection", () => {
  it("shows the table newest first, a dash for an empty month and the streak", async () => {
    await show({
      months: [
        month("2026-10", 0, 0),
        month("2026-11", 10, 9),
        month("2026-12", 6, 4, true),
      ],
      openFlagsWithoutMonth: 3,
      streak: 1,
    });

    const rows = screen.getAllByTestId(/^scorecard-2026/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "scorecard-2026-12",
      "scorecard-2026-11",
      "scorecard-2026-10",
    ]);
    expect(rows[0].textContent).toContain("2026-12 *");
    expect(rows[0].textContent).toContain("67%");
    expect(rows[1].textContent).toContain("90%");
    const cells = rows[2].querySelectorAll("td");
    expect(cells[3].textContent).toBe("-");
    expect(rows[2].textContent).not.toContain("%");
    cleanup();
    await show({
      months: [month("2026-11", 201, 1), month("2026-12", 201, 200)],
      openFlagsWithoutMonth: 0,
      streak: 0,
    });
    expect(screen.getByTestId("scorecard-2026-11").textContent).toContain("1%");
    expect(screen.getByTestId("scorecard-2026-12").textContent).toContain(
      "99%",
    );
    cleanup();
    await show({
      months: [
        month("2026-10", 0, 0),
        month("2026-11", 10, 9),
        month("2026-12", 6, 4, true),
      ],
      openFlagsWithoutMonth: 3,
      streak: 1,
    });
    expect(screen.getByTestId("scorecard-streak").textContent).toBe("streak:1");
    expect(screen.getByText("openFlags:3")).toBeTruthy();
    expect(screen.getByText("openHelp")).toBeTruthy();
  });

  it("shows an empty state, not zeros, when there is nothing", async () => {
    await show({
      months: [month("2026-12", 0, 0, true)].map((m) => ({ ...m, open: 0 })),
      openFlagsWithoutMonth: 0,
      streak: 0,
    });

    expect(screen.getByText("empty")).toBeTruthy();
    expect(screen.queryByTestId("scorecard-streak")).toBeNull();
  });
});
