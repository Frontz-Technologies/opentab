// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  Field,
  SectionHeading,
  inputClass,
} from "../components/forms/form-field";

describe("Field", () => {
  it("renders the label text and its children", () => {
    render(
      <Field label="Company">
        <input name="company" />
      </Field>,
    );
    expect(screen.getByText("Company")).toBeTruthy();
    expect(document.querySelector('input[name="company"]')).toBeTruthy();
  });

  it("shows no asterisk by default", () => {
    const { container } = render(
      <Field label="Company">
        <input />
      </Field>,
    );
    expect(container.querySelector("label span")).toBeNull();
    expect(container.querySelector("label")?.textContent).toBe("Company");
  });

  it("shows a tertiary asterisk inside the label when required", () => {
    const { container } = render(
      <Field label="Company" required>
        <input />
      </Field>,
    );
    const star = container.querySelector("label span");
    expect(star?.textContent).toBe("*");
    expect(star?.className).toContain("text-tertiary");
    expect(star?.className).toContain("ml-0.5");
  });

  it("renders the hint paragraph only when a hint is passed", () => {
    const { container, rerender } = render(
      <Field label="VAT rate">
        <input />
      </Field>,
    );
    expect(container.querySelector("p")).toBeNull();
    rerender(
      <Field label="VAT rate" hint="Leave empty for the default">
        <input />
      </Field>,
    );
    const hint = container.querySelector("p");
    expect(hint?.textContent).toBe("Leave empty for the default");
    expect(hint?.className).toContain("text-xs");
    expect(hint?.className).toContain("text-on-surface-variant/70");
  });

  it("styles the label as a block, on-surface, 14px medium text", () => {
    const { container } = render(
      <Field label="Company">
        <input />
      </Field>,
    );
    const label = container.querySelector("label");
    expect(label?.className).toContain("block");
    expect(label?.className).not.toContain("flex");
    expect(label?.className).toContain("text-sm");
    expect(label?.className).toContain("font-medium");
    expect(label?.className).toContain("text-on-surface");
    expect(label?.className).not.toContain("select-none");
    expect(label?.className).not.toContain("leading-none");
  });

  it("stacks label, control and hint with 6px spacing", () => {
    const { container } = render(
      <Field label="Company">
        <input />
      </Field>,
    );
    expect((container.firstChild as HTMLElement).className).toContain(
      "space-y-1.5",
    );
  });
});

describe("SectionHeading", () => {
  it("renders an h3 with the heading styles", () => {
    render(<SectionHeading>Address</SectionHeading>);
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe("Address");
    expect(heading.className).toContain("font-headline");
    expect(heading.className).toContain("text-lg");
    expect(heading.className).toContain("font-bold");
    expect(heading.className).toContain("mb-4");
  });
});

describe("inputClass", () => {
  it("keeps the 48px rounded input look", () => {
    expect(inputClass).toContain("h-12");
    expect(inputClass).toContain("rounded-xl");
    expect(inputClass).toContain("px-4");
    expect(inputClass).toContain("border-none");
    expect(inputClass).toContain("bg-surface-container-lowest");
  });
});
