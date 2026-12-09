/**
 * Dashboard widgets: figures the chat can also give, read from the tool
 * catalogue so a widget and the chat never disagree. Widget code does not
 * query reports itself (ESLint enforces it).
 *
 * @example
 *   const widgets = await loadPinnedWidgets(session);
 */
export { loadPinnedWidgets } from "./load";
export { getVatPositionOnce } from "./vat-position";
export {
  buildRevenueWidget,
  buildTaxWidget,
  buildUnpaidWidget,
  buildVatWidget,
} from "./build";
export type { PinnedWidget, PinnedWidgetId } from "./build";
