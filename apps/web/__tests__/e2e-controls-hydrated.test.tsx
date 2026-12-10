// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act } from "react";
import { controlsHydrated } from "../../../e2e/hydration";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Form() {
  return (
    <form>
      <input name="a" />
      <input type="hidden" name="h" />
      <button type="button">Save</button>
    </form>
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("controlsHydrated (e2e)", () => {
  it("is false for server HTML and true once React has hydrated it", async () => {
    document.body.innerHTML = `<div id="root">${renderToString(<Form />)}</div>`;
    expect(controlsHydrated()).toBe(false);

    await act(async () => {
      hydrateRoot(document.getElementById("root")!, <Form />);
    });
    expect(controlsHydrated()).toBe(true);
  });

  it("is true for a page without controls", () => {
    document.body.innerHTML = "<p>Loading</p>";
    expect(controlsHydrated()).toBe(true);
  });
});
