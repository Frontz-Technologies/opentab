// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { TrendingUp } from "lucide-react";
import { KpiCard } from "../components/reports/kpi-card";

function renderCard(value: string, variant?: "hero") {
  render(
    <KpiCard
      label="Revenue"
      value={value}
      icon={TrendingUp}
      changePercent={null}
      secondary=""
      variant={variant}
    />,
  );
  return screen.getByTestId("kpi-value");
}

describe("KpiCard value", () => {
  it("never truncates: no ellipsis class, no wrapping", () => {
    const el = renderCard("€2.321,40");
    expect(el.className).not.toMatch(/truncate/);
    expect(el.className).toMatch(/whitespace-nowrap/);
    expect(el.textContent).toBe("€2.321,40");
  });

  it("sizes the text from the card width and the text length", () => {
    const short = renderCard("€9.00");
    expect(short.style.fontSize).toBe("min(var(--cap), calc(100cqw / 3.5))");
  });

  it("gives a longer amount a smaller font than a short one", () => {
    const el = renderCard("-CHF 9.999,99");
    expect(el.style.fontSize).toContain("/ 9.1");
  });
});

describe("KpiCard shared size", () => {
  it("sizes a short value like the longest value of its row", () => {
    render(
      <KpiCard
        label="Expenses"
        value="€9,00"
        sizeChars={13}
        icon={TrendingUp}
        changePercent={null}
        secondary=""
      />,
    );
    expect(screen.getByTestId("kpi-value").style.fontSize).toContain("/ 9.1");
  });
});
