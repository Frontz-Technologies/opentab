export type ForwardLevel = "off" | "info" | "warn" | "error";
export type LogLevel = "debug" | "info" | "warn" | "error";

/** Parses LOG_FORWARD_LEVEL; null when it is set but not recognised. */
export function parseForwardLevel(
  raw: string | undefined,
): ForwardLevel | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "") return "off";
  if (["off", "info", "warn", "error"].includes(value)) {
    return value as ForwardLevel;
  }
  return null;
}

/** True when a line of `level` is sent under the `forward` setting. */
export function shouldForward(level: LogLevel, forward: ForwardLevel): boolean {
  if (forward === "off" || level === "debug") return false;
  const rank = ["debug", "info", "warn", "error"];
  return rank.indexOf(level) >= rank.indexOf(forward);
}
