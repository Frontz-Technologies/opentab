import { describe, it, expect } from "vitest";
import {
  parseForwardLevel,
  shouldForward,
  type ForwardLevel,
  type LogLevel,
} from "@/lib/logging/forward-level";

describe("parseForwardLevel", () => {
  it.each([
    [undefined, "off"],
    ["", "off"],
    ["   ", "off"],
    ["info", "info"],
    ["WARN", "warn"],
    [" Info ", "info"],
    ["ErRoR", "error"],
    ["off", "off"],
    ["debug", null],
    ["verbose", null],
    ["on", null],
  ])("parses %j", (raw, expected) => {
    expect(parseForwardLevel(raw)).toBe(expected);
  });
});

describe("shouldForward", () => {
  const levels: LogLevel[] = ["debug", "info", "warn", "error"];
  const sends: Record<ForwardLevel, LogLevel[]> = {
    off: [],
    info: ["info", "warn", "error"],
    warn: ["warn", "error"],
    error: ["error"],
  };
  for (const forward of Object.keys(sends) as ForwardLevel[]) {
    it.each(levels)(`forward=${forward}, level=%s`, (level) => {
      expect(shouldForward(level, forward)).toBe(
        sends[forward].includes(level),
      );
    });
  }
});
