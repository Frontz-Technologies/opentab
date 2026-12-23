// @vitest-environment jsdom
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";

// The React build inside Next 15.5 forgets a wake-up that arrives while it is
// rendering, so a save or a navigation can stay pending forever.
// `patches/next@15.5.31.patch` backports the fix (react/react#36134). Remove
// the patch once we run a Next version that contains it: 16.3.0 or later, or
// a 15.5 release with vercel/next.js#100770. Keep this test: it checks the
// installed Next, patched or not.

afterEach(() => vi.unstubAllEnvs());

it("a transition ends when its data arrives during the render", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const require = createRequire(import.meta.url);
  const React = require("next/dist/compiled/react") as typeof import("react");
  const { createRoot } =
    require("next/dist/compiled/react-dom/client") as typeof import("react-dom/client");

  // Like a row of a server response that lands between React's read and its
  // subscription: the first read throws, and `then` calls back at once.
  let arrived = false;
  const row = {
    then(wake: () => void) {
      arrived = true;
      wake();
    },
  };
  const lazyRow = {
    $$typeof: Symbol.for("react.lazy"),
    _payload: null,
    _init() {
      if (!arrived) throw row;
      return "new";
    },
  } as unknown as React.ReactNode;

  let show!: (next: React.ReactNode) => void;
  function Page() {
    const [content, setContent] = React.useState<React.ReactNode>("old");
    show = setContent;
    return React.createElement(React.Suspense, { fallback: "..." }, content);
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  root.render(React.createElement(Page));
  await vi.waitFor(() => expect(container.textContent).toBe("old"), 2_000);

  React.startTransition(() => show(lazyRow));
  await vi.waitFor(() => expect(container.textContent).toBe("new"), 2_000);
  root.unmount();
});
