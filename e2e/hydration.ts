/**
 * True once React took over every control (`__reactProps$`): an earlier fill is
 * lost. Needs a full `load`. Runs in the browser: use nothing else from here.
 */
export function controlsHydrated(): boolean {
  const controls = document.querySelectorAll(
    "input:not([type='hidden']), textarea, select, button",
  );
  return Array.from(controls).every((control) =>
    Object.keys(control).some((key) => key.startsWith("__reactProps$")),
  );
}
