// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { NumberFormatProvider } from "../components/providers/number-format-provider";
import { ToolBarRows } from "../components/ai/tool-results/bar-rows";

function rows(c: HTMLElement) {
  return Array.from(c.querySelectorAll("li")).map((li) => ({
    text: li.textContent ?? "",
    fill: li.querySelector<HTMLElement>("[data-testid=tool-bar-fill]")!,
  }));
}

describe("ToolBarRows", () => {
  it("is a real list with the values as text and widths against the largest", () => {
    const { container } = render(
      <ToolBarRows
        currency="EUR"
        data={[
          { label: "Acme Ltd", value: 900 },
          { label: "Birch Co", value: 450 },
        ]}
      />,
    );
    expect(container.querySelector("ul")).not.toBeNull();
    expect(container.querySelector("[role=img]")).toBeNull();
    const r = rows(container);
    expect(r[0].text).toContain("Acme Ltd");
    expect(r[0].text).toMatch(/900/);
    expect(r[0].fill.style.width).toBe("100%");
    expect(r[1].fill.style.width).toBe("50%");
  });

  it("a negative row keeps its minus sign, a bar by size and the error colour", () => {
    const { container } = render(
      <ToolBarRows
        currency="EUR"
        data={[
          { label: "Sales", value: 1000 },
          { label: "Refunds", value: -500 },
        ]}
      />,
    );
    const r = rows(container);
    expect(r[1].text).toMatch(/[-−]/);
    expect(r[1].fill.style.width).toBe("50%");
    expect(r[1].fill.className).toContain("bg-error");
    expect(r[0].fill.className).not.toContain("bg-error");
  });

  it("a zero row is an empty track, also when every row is zero", () => {
    const { container } = render(
      <ToolBarRows
        currency="EUR"
        data={[
          { label: "None", value: 0 },
          { label: "Also none", value: 0 },
        ]}
      />,
    );
    for (const r of rows(container)) expect(r.fill.style.width).toBe("0%");
  });

  it("a huge value stays whole on one line, never shrunk or cut", () => {
    const { container } = render(
      <NumberFormatProvider value="fr">
        <ToolBarRows
          currency="EUR"
          data={[{ label: "Big", value: 9999999999.99 }]}
        />
      </NumberFormatProvider>,
    );
    const value = container.querySelectorAll("li span")[1] as HTMLElement;
    expect(value.className).toContain("shrink-0");
    expect(value.className).toContain("whitespace-nowrap");
    expect(value.className).toContain("tabular-nums");
    expect(value.textContent).toContain(" ");
    expect(value.textContent).not.toMatch(/ /);
    expect(value.textContent!.replace(/\D/g, "")).toBe("999999999999");
  });

  it("a long name truncates with the full name in title", () => {
    const long = "N".repeat(200);
    const { container } = render(
      <ToolBarRows currency="EUR" data={[{ label: long, value: 5 }]} />,
    );
    const name = container.querySelector("li span") as HTMLElement;
    expect(name.className).toContain("truncate");
    expect(name.className).toContain("min-w-0");
    expect(name.getAttribute("title")).toBe(long);
  });

  it("wrapLabels lets a long label wrap whole instead of cutting it", () => {
    const { container } = render(
      <ToolBarRows
        wrapLabels
        currency="EUR"
        data={[{ label: "Καθυστέρηση άνω των 90 ημερών", value: 5 }]}
      />,
    );
    const name = container.querySelector("li span") as HTMLElement;
    expect(name.className).not.toContain("truncate");
    expect(name.className).toContain("break-words");
  });
});
