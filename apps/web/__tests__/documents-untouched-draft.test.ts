import { describe, expect, it } from "vitest";
import { isUntouchedDraft } from "@/lib/documents/untouched-draft";

const AT = "2026-03-10T10:00:00.000Z";
const ROW = "row-1";
const draft = (updatedAt: Date = new Date(AT)) => ({ updatedAt });
const one = { rowIds: [ROW], attachmentRowIds: [ROW] };

describe("isUntouchedDraft", () => {
  it("QW-57 is true when every rule holds", () => {
    expect(
      isUntouchedDraft(
        draft(),
        AT,
        { rowIds: [ROW], attachmentRowIds: [ROW, ROW] },
        ROW,
      ),
    ).toBe(true);
  });

  it("QW-57 is true with no attachments", () => {
    expect(
      isUntouchedDraft(
        draft(),
        AT,
        { rowIds: [ROW], attachmentRowIds: [] },
        ROW,
      ),
    ).toBe(true);
  });

  it("QW-57 is false when updatedAt moved by 1 ms", () => {
    const moved = draft(new Date(new Date(AT).getTime() + 1));
    expect(isUntouchedDraft(moved, AT, one, ROW)).toBe(false);
  });

  it("QW-57 is false without a usable draftUpdatedAt", () => {
    expect(isUntouchedDraft(draft(), null, one, ROW)).toBe(false);
    expect(isUntouchedDraft(draft(), "not a date", one, ROW)).toBe(false);
  });

  it("QW-57 is true with a second linked record and its file", () => {
    const two = { rowIds: [ROW, "row-2"], attachmentRowIds: [ROW, "row-2"] };
    expect(isUntouchedDraft(draft(), AT, two, ROW)).toBe(true);
  });

  it("QW-57 is false when the card's record is not linked", () => {
    const other = { rowIds: ["row-2"], attachmentRowIds: [] };
    expect(isUntouchedDraft(draft(), AT, other, ROW)).toBe(false);
    const none = { rowIds: [], attachmentRowIds: [] };
    expect(isUntouchedDraft(draft(), AT, none, ROW)).toBe(false);
  });

  it("QW-57 is false with a user attachment or another row's", () => {
    const user = { rowIds: [ROW], attachmentRowIds: [ROW, null] };
    expect(isUntouchedDraft(draft(), AT, user, ROW)).toBe(false);
    const other = { rowIds: [ROW], attachmentRowIds: [ROW, "row-3"] };
    expect(isUntouchedDraft(draft(), AT, other, ROW)).toBe(false);
  });
});
