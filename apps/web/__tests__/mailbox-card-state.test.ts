import { describe, expect, it } from "vitest";
import { mailboxCardState } from "../app/(app)/settings/integrations/mailbox/card-state";

describe("mailboxCardState", () => {
  it("says not connected without a mailbox", () => {
    expect(mailboxCardState(null)).toBe("not_connected");
  });

  it("says reading only when it is on and the last run did not fail", () => {
    expect(mailboxCardState({ enabled: true, sync: null })).toBe("reading");
    expect(mailboxCardState({ enabled: true, sync: { lastError: null } })).toBe(
      "reading",
    );
  });

  it("says needs attention after a failed run, as the settings page does", () => {
    expect(
      mailboxCardState({ enabled: true, sync: { lastError: "auth_failed" } }),
    ).toBe("needs_attention");
  });

  it("says paused for a paused mailbox, even with an old error", () => {
    expect(
      mailboxCardState({ enabled: false, sync: { lastError: "auth_failed" } }),
    ).toBe("paused");
  });
});
