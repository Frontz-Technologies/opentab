// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ToolBarChart } from "../components/ai/tool-results/bar-chart";

// jsdom has no ResizeObserver, which Recharts' ResponsiveContainer needs.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

// jsdom measures every element as 0x0, and Recharts then draws nothing. Give the
// chart container a size and the text probes a small one.
vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
  function (this: HTMLElement) {
    const chart = this.classList.contains("recharts-responsive-container");
    const [width, height] = chart ? [320, 200] : [40, 10];
    return {
      width,
      height,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      toJSON: () => ({}),
    };
  },
);

const data = [
  { label: "Acme Ltd", value: 900 },
  { label: "Birch Co", value: 600 },
  { label: "Cedar Inc", value: 300 },
];

function bars(c: HTMLElement) {
  return Array.from(
    c.querySelectorAll(".recharts-bar-rectangle .recharts-rectangle"),
  ).map((el) => ({
    x: Number(el.getAttribute("x")),
    y: Number(el.getAttribute("y")),
  }));
}

function svgText(c: HTMLElement) {
  return Array.from(c.querySelectorAll("svg text")).map((t) =>
    (t.textContent ?? "").replace(/\s/g, ""),
  );
}

describe("ToolBarChart", () => {
  it("horizontal: names are axis labels and each bar has its own row", () => {
    const { container } = render(
      <ToolBarChart
        data={data}
        currency="EUR"
        title="Top clients"
        horizontal
      />,
    );
    expect(container.querySelector(".recharts-yAxis")).not.toBeNull();
    const text = svgText(container);
    for (const d of data) expect(text).toContain(d.label.replace(/\s/g, ""));

    const rows = bars(container);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.y)).size).toBe(3);
  });

  it("columns: names are axis labels and each bar has its own column", () => {
    const { container } = render(
      <ToolBarChart data={data} currency="EUR" title="By month" />,
    );
    expect(container.querySelector(".recharts-xAxis")).not.toBeNull();
    const text = svgText(container);
    for (const d of data) expect(text).toContain(d.label.replace(/\s/g, ""));

    const cols = bars(container);
    expect(cols).toHaveLength(3);
    expect(new Set(cols.map((r) => r.x)).size).toBe(3);
  });

  it("keeps a long value label on one line", () => {
    const { container } = render(
      <NumberFormatProvider value="fr">
        <ToolBarChart
          data={[{ label: "Big", value: 1234567890.5 }]}
          currency="EUR"
          title="Big"
          horizontal
        />
      </NumberFormatProvider>,
    );
    const label = Array.from(container.querySelectorAll("svg text"))
      .map((t) => t.textContent ?? "")
      .find((t) => /\d/.test(t));
    expect(label).toBeDefined();
    expect(label).toContain("\u00a0");
    expect(label).not.toMatch(/ /);
  });
});
