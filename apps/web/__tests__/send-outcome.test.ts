import { describe, expect, it } from "vitest";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS } from "@opentab/db/schema";
import { currentCopies, sendOutcome } from "../lib/country/send-outcome";

const row = (status: number, unclear = false) => ({ status, unclear });

describe("sendOutcome", () => {
  it("a failed send is unclear only when its row says so", () => {
    for (const status of [STATUS.FAILED, STATUS.FAILED_PERMANENT]) {
      expect(sendOutcome(row(status))).toBe("refused");
      expect(sendOutcome(row(status, true))).toBe("unclear");
    }
  });
  it("a send still pending is unclear", () => {
    expect(sendOutcome(row(STATUS.PENDING))).toBe("unclear");
  });
  it("a confirmed or cancelled send is settled", () => {
    expect(sendOutcome(row(STATUS.CONFIRMED))).toBe("settled");
    expect(sendOutcome(row(STATUS.CANCELLED))).toBe("settled");
  });
});

describe("currentCopies", () => {
  const { CONFIRMED, CANCELLED, FAILED, PENDING } = STATUS;
  const at = (id: string, status: number, attemptCount = 1, kind = "a") => ({
    id,
    kind,
    status,
    attemptCount,
  });
  it.each([
    ["nothing sent", [], []],
    ["refused before sending", [at("1", FAILED, 0)], []],
    ["a running send", [at("1", PENDING, 0)], ["1"]],
    ["the newest wins", [at("2", CANCELLED), at("1", FAILED)], ["2"]],
    ["confirmed, then failed", [at("2", FAILED), at("1", CONFIRMED)], ["1"]],
    [
      "confirmed, then refused before sending",
      [at("2", FAILED, 0), at("1", CONFIRMED)],
      ["1"],
    ],
    [
      "two confirmed: the newest",
      [at("2", CONFIRMED), at("1", CONFIRMED)],
      ["2"],
    ],
    [
      "each integration on its own",
      [at("2", CANCELLED), at("1", CONFIRMED, 1, "b")],
      ["2", "1"],
    ],
  ])("%s", (_, rows, ids) => {
    expect(currentCopies(rows).map((r) => r.id)).toEqual(ids);
  });
});
