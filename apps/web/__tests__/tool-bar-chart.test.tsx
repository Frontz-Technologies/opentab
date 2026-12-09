// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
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

  it("keeps the figures for screen readers outside the image role", () => {
    const { container } = render(
      <ToolBarChart data={data} currency="EUR" title="By month" />,
    );
    const image = container.querySelector('[role="img"]');
    const list = container.querySelector("ul.sr-only");
    expect(image).not.toBeNull();
    expect(list).not.toBeNull();
    expect(image!.contains(list)).toBe(false);
    expect(list!.textContent).toContain("Acme Ltd");
  });
});
