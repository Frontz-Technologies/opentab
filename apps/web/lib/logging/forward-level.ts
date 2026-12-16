export type ForwardLevel = "off" | "info" | "warn" | "error";
export type LogLevel = "debug" | "info" | "warn" | "error";

/** Parses LOG_FORWARD_LEVEL; null when it is set but not recognised. */
export function parseForwardLevel(
  raw: string | undefined,
): ForwardLevel | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "") return "off";
  if (
    value === "off" ||
    value === "info" ||
    value === "warn" ||
    value === "error"
  ) {
    return value;
  }
  return null;
}

/** True when a line of `level` is sent under the `forward` setting. */
export function shouldForward(level: LogLevel, forward: ForwardLevel): boolean {
  if (forward === "off" || level === "debug") return false;
  const rank: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
  };
  return rank[level] >= rank[forward];
}
