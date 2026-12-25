/** The tools that take an `entity`. Any other tool name is kept as it is, so saved threads still show. */
const SHARED_TOOLS = new Set([
  "describe",
  "search",
  "get",
  "create",
  "update",
  "delete",
  "act",
  "report",
]);

const SAFE_KEY = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * What names a call and picks its card. A call of a shared tool is named by
 * its action (`report`, `act`) or by tool and entity (`search_contact`); a tool of an
 * older version keeps its own name, so saved threads still show.
 */
export function callKey(toolName: string, input: unknown): string {
  if (!SHARED_TOOLS.has(toolName)) return toolName;
  const { entity, action } = (input ?? {}) as Record<string, unknown>;
  const part = toolName === "act" || toolName === "report" ? action : entity;
  if (typeof part !== "string" || !SAFE_KEY.test(part)) return toolName;
  return toolName === "act" || toolName === "report"
    ? part
    : `${toolName}_${part}`;
}

/**
 * The failure a shared tool returned as its result (`{ error: { code } }`):
 * the call finished, but nothing was done. Null for any other output.
 */
export function failureCode(output: unknown): string | null {
  const error = (output as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === "string" ? error.code : null;
}
