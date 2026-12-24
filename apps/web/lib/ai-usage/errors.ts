/** The organisation's deployment-key spend for this UTC month reached the budget. */
export class AiBudgetExceededError extends Error {
  readonly code = "ai_budget_exceeded";
  constructor() {
    super("ai_budget_exceeded");
    this.name = "AiBudgetExceededError";
  }
}

/** A demo organisation has no AI budget: the operator's key is not open to it. */
export class AiDemoUnavailableError extends Error {
  readonly code = "ai_demo_unavailable";
  constructor() {
    super("ai_demo_unavailable");
    this.name = "AiDemoUnavailableError";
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

export type AiLimitCode = AiLimitError["code"];

export type AiLimitError =
  AiBudgetExceededError | AiConfigError | AiDemoUnavailableError;

/**
 * Finds a budget or configuration error in `error`, also inside the AI SDK's
 * retry error (`lastError`) and in `cause`. Callers rethrow it instead of
 * treating it as a failed read.
 */
export function findAiLimitError(error: unknown): AiLimitError | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    if (current instanceof AiBudgetExceededError) return current;
    if (current instanceof AiConfigError) return current;
    if (current instanceof AiDemoUnavailableError) return current;
    seen.add(current);
    const next = current as { lastError?: unknown; cause?: unknown };
    current = next.lastError ?? next.cause;
  }
  return undefined;
}
