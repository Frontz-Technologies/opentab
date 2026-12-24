/**
 * True when a server action refused the call because the user's role lacks the
 * permission: `{ error: "forbidden" }`, `{ error: { _: ["forbidden"] } }` or
 * `{ code: "forbidden" }`. Show `common.noPermission` for it.
 */
export function isForbidden(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const { error, code } = result as { error?: unknown; code?: unknown };
  if (error === "forbidden" || code === "forbidden") return true;
  if (error && typeof error === "object") {
    return Object.values(error).some(
      (v) => v === "forbidden" || (Array.isArray(v) && v.includes("forbidden")),
    );
  }
  return false;
}

/** True when a server action refused the call for the shared demo account. */
export function isDemoLimit(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  return (result as { error?: unknown }).error === "demo_limit";
}
