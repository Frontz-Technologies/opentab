// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act, Suspense } from "react";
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

  it("is false while a Suspense boundary is still dehydrated", async () => {
    const never = new Promise<never>(() => {});
    function Pending(): never {
      throw never;
    }
    function Page() {
      return (
        <div>
          <button type="button">Root</button>
          <Suspense fallback={null}>
            <Pending />
          </Suspense>
        </div>
      );
    }
    // The boundary's server HTML holds a control that React has not taken over.
    document.body.innerHTML =
      '<div id="root"><div><button type="button">Root</button><!--$--><input name="late"><!--/$--></div></div>';
    await act(async () => {
      hydrateRoot(document.getElementById("root")!, <Page />);
    });
    expect(controlsHydrated()).toBe(false);
  });

  it("is true for a page without controls", () => {
    document.body.innerHTML = "<p>Loading</p>";
    expect(controlsHydrated()).toBe(true);
  });
});
