import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  isDirectSubmissionEnabled,
  DIRECT_SUBMISSION_DISABLED_CODE,
} from "@/lib/config/direct-submission";

const ENV_KEY = "EINVOICING_DIRECT_SUBMISSION";

describe("isDirectSubmissionEnabled", () => {
  beforeEach(() => {
    delete process.env[ENV_KEY];
  });

  afterEach(() => {
    delete process.env[ENV_KEY];
  });

  it("is off when the variable is unset", () => {
    expect(isDirectSubmissionEnabled()).toBe(false);
  });

  it.each([
    ["", false],
    ["   ", false],
    ["on", true],
    [" ON ", true],
    ["true", true],
    ["TRUE", true],
    ["1", true],
    [" 1 ", true],
    ["off", false],
    ["false", false],
    ["0", false],
    ["no", false],
    ["yes", false],
    ["banana", false],
  ])("EINVOICING_DIRECT_SUBMISSION=%j gives %s", (value, expected) => {
    process.env[ENV_KEY] = value;
    expect(isDirectSubmissionEnabled()).toBe(expected);
  });

  it("exports the stable refusal code", () => {
    expect(DIRECT_SUBMISSION_DISABLED_CODE).toBe("DIRECT_SUBMISSION_DISABLED");
  });
});
