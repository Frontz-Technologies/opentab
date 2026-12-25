import { describe, expect, it } from "vitest";
import { translate } from "@/lib/capabilities/areas/documents/errors";
import type { CapabilityError } from "@/lib/capabilities/core/errors";
import {
  DocumentConflictError,
  DocumentNotFoundError,
  InvalidContentError,
  InvalidLinkError,
  InvalidTransitionError,
  PaymentRefusedError,
  PeriodClosedError,
} from "@/lib/books";

const t = (e: unknown) => translate(e, "invoice") as CapabilityError;
const reason = (e: CapabilityError) =>
  e.extra?.issues?.find((i) => i.path === "reason")?.message;
const dbError = (extra: object) =>
  Object.assign(new Error("invalid input syntax: secret"), extra);

describe("translate: what lib/books throws, as a typed refusal", () => {
  it.each([
    ["duplicate", "conflict"],
    ["rule", "invalid_input"],
    ["reference", "invalid_input"],
  ] as const)("a %s conflict is %s with its reason word", (why, code) => {
    const err = t(new DocumentConflictError(why, "k"));
    expect(err.code).toBe(code);
    expect(reason(err)).toBe(why);
  });

  it.each([
    ["22007", dbError({ code: "22007" })],
    ["22P02 as a cause", dbError({ cause: { code: "22P02" } })],
    ["23502", dbError({ code: "23502" })],
  ])(
    "a database error %s is invalid_value and never leaks its text",
    (_n, raw) => {
      const err = t(raw);
      expect(err.code).toBe("invalid_input");
      expect(reason(err)).toBe("invalid_value");
      expect(err.message).not.toContain("secret");
    },
  );

  it("returns other errors unchanged", () => {
    const boom = new Error("boom");
    const timeout = dbError({ code: "57014" });
    expect(translate(boom, "invoice")).toBe(boom);
    expect(translate(timeout, "invoice")).toBe(timeout);
  });

  it("carries the amount that would fit", () => {
    const min = t(
      new InvalidContentError("total_below_committed", "x", "124.00"),
    );
    expect(min.code).toBe("invalid_state");
    expect(min.extra?.issues).toEqual(
      expect.arrayContaining([
        { path: "reason", message: "total_below_committed" },
        { path: "minimum", message: "124.00" },
      ]),
    );
    const left = t(new InvalidLinkError("over_credit", "x", "30.00"));
    expect(left.extra?.issues).toContainEqual({
      path: "remaining",
      message: "30.00",
    });
    const none = t(new InvalidContentError("series_required", "x"));
    expect(none.code).toBe("invalid_input");
    expect(none.extra?.issues?.map((i) => i.path)).toEqual(["reason"]);
  });

  it("maps not found, a closed period and a refused transition", () => {
    expect(t(new DocumentNotFoundError()).code).toBe("not_found");
    expect(t(new PaymentRefusedError("payment_not_found", "x")).code).toBe(
      "not_found",
    );
    const closed = t(
      new PeriodClosedError("2026-01-01", "2026-01-01", "2026-12-31"),
    );
    expect([closed.code, reason(closed)]).toEqual([
      "invalid_state",
      "period_closed",
    ]);
    const moved = t(
      new InvalidTransitionError("issue", ["void"], "invoice", "void"),
    );
    expect(moved.extra?.nextActions).toEqual(["void_invoice"]);
  });
});
