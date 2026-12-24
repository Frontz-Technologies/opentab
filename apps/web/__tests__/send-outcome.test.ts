import { describe, expect, it } from "vitest";
import { COUNTRY_INTEGRATION_SUBMISSION_STATUS as STATUS } from "@opentab/db/schema";
import { sendOutcome } from "../lib/country/send-outcome";

const row = (over: Partial<Parameters<typeof sendOutcome>[0]>) => ({
  status: STATUS.FAILED as number,
  errorCode: null,
  attemptCount: 0,
  hasResponse: false,
  ...over,
});

describe("sendOutcome", () => {
  it("a refusal before sending is definite", () => {
    expect(sendOutcome(row({}))).toBe("refused");
  });
  it("an answer from the authority is definite", () => {
    expect(
      sendOutcome(
        row({ errorCode: "228", attemptCount: 1, hasResponse: true }),
      ),
    ).toBe("refused");
    expect(sendOutcome(row({ status: STATUS.FAILED_PERMANENT }))).toBe(
      "refused",
    );
  });
  it("a send with no clear answer is unclear", () => {
    expect(
      sendOutcome(row({ errorCode: "SEND_UNCLEAR", attemptCount: 1 })),
    ).toBe("unclear");
    expect(sendOutcome(row({ attemptCount: 1 }))).toBe("unclear");
  });
  it("a send still pending is unclear", () => {
    expect(sendOutcome(row({ status: STATUS.PENDING }))).toBe("unclear");
  });
  it("a confirmed or cancelled send is settled", () => {
    expect(sendOutcome(row({ status: STATUS.CONFIRMED }))).toBe("settled");
    expect(sendOutcome(row({ status: STATUS.CANCELLED }))).toBe("settled");
  });
});
