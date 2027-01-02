/** True for each shape of a role refusal; show `common.noPermission`. */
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
