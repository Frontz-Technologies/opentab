/**
 * Figures read from the tool catalogue, so a widget and the chat never disagree.
 * Widget code never queries reports itself (ESLint).
 *
 * @example
 *   const widgets = await loadPinnedWidgets(session);
 */
export { loadPinnedWidgets } from "./load";
export { getVatPositionOnce } from "./vat-position";
export type { PinnedWidget } from "./build";
