import type { ExpenseGroupType } from "@opentab/db/schema";

// Native <select> optgroups cannot be coloured via CSS, so use a coloured emoji
// marker. Drop this once the dropdown is custom.
export const GROUP_TYPE_MARKER: Record<ExpenseGroupType, string> = {
  operating_expense: "🟢",
  purchase: "🟡",
  asset: "🟣",
  other: "⚪",
};
