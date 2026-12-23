/** The organisation's deployment-key spend for this UTC month reached the budget. */
export class AiBudgetExceededError extends Error {
  readonly code = "ai_budget_exceeded";
  constructor() {
    super("ai_budget_exceeded");
    this.name = "AiBudgetExceededError";
  }
}

/** A budget is set but a deployment model has no price: the spend cannot be counted. */
export class AiConfigError extends Error {
  readonly code = "ai_config";
  constructor() {
    super("ai_config");
    this.name = "AiConfigError";
  }
}

/**
 * Finds a budget or configuration error in `error`, also inside the AI SDK's
 * retry error (`lastError`) and in `cause`. Callers rethrow it instead of
 * treating it as a failed read.
 */
export function findAiLimitError(
  error: unknown,
): AiBudgetExceededError | AiConfigError | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    if (current instanceof AiBudgetExceededError) return current;
    if (current instanceof AiConfigError) return current;
    seen.add(current);
    const next = current as { lastError?: unknown; cause?: unknown };
    current = next.lastError ?? next.cause;
  }
  return undefined;
}
