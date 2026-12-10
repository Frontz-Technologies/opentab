/**
 * True once React has taken over every form control and button on the page.
 *
 * The root layout's `data-hydrated` marker only says the root hydrated. A page
 * under a `loading.tsx` or a Suspense boundary hydrates later, on its own, and
 * a fill in that gap is lost: the input shows the text, React's state doesn't.
 * React attaches `__reactProps$<key>` to each element it has hydrated, so an
 * unhydrated control has none.
 *
 * Valid only after a full `load`, when the streamed Suspense content is in the
 * DOM (`goReady` and `reloadHydrated` wait for it).
 *
 * It runs in the browser (`page.waitForFunction`), so it uses nothing else
 * from this file.
 */
export function controlsHydrated(): boolean {
  const controls = document.querySelectorAll(
    "input:not([type='hidden']), textarea, select, button",
  );
  return Array.from(controls).every((control) =>
    Object.keys(control).some((key) => key.startsWith("__reactProps$")),
  );
}
