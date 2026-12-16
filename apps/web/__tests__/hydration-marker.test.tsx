// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { HydrationMarker } from "../components/layout/hydration-marker";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.hydrated;
});

describe("HydrationMarker", () => {
  it("sets data-hydrated on <html> after mount and renders nothing", () => {
    expect(document.documentElement.dataset.hydrated).toBeUndefined();
    const { container } = render(<HydrationMarker />);
    expect(document.documentElement.dataset.hydrated).toBe("true");
    expect(container.innerHTML).toBe("");
  });
});
