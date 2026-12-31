import { describe, expect, it, vi } from "vitest";
import type { Db } from "@opentab/db";
import { OrgLockTimeoutError, takeOrgTurn } from "@/lib/documents/lock";

// PGlite has one connection, so a waiting lock is stated, not made.

describe("takeOrgTurn", () => {
  it("gives up with its own error when the turn does not come", async () => {
    const late = Object.assign(new Error("query failed"), {
      cause: { code: "55P03" },
    });
    const execute = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(late);
    const tx = {
      transaction: (fn: (sp: unknown) => unknown) => fn({ execute }),
    } as unknown as Db;

    await expect(takeOrgTurn(tx, "o1")).rejects.toBeInstanceOf(
      OrgLockTimeoutError,
    );
  });
});
