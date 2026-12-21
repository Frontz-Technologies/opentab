import { describe, expect, it } from "vitest";
import { HostError } from "../src";

describe("HostError", () => {
  it("carries a fixed code and no other text", () => {
    const err = new HostError("host_not_allowed");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("HostError");
    expect(err.code).toBe("host_not_allowed");
    expect(err.message).toBe("host_not_allowed");
  });
});
