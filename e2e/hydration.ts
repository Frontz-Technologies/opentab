/**
 * True once React took over every control (`__reactProps$`): `data-hydrated` marks the root only.
 * Valid after a full `load`; runs in the browser, so it uses nothing else from this file.
 */
export function controlsHydrated(): boolean {
  const controls = document.querySelectorAll(
    "input:not([type='hidden']), textarea, select, button",
  );
  return Array.from(controls).every((control) =>
    Object.keys(control).some((key) => key.startsWith("__reactProps$")),
  );
}
