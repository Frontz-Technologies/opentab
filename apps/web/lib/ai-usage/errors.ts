/** The organisation's deployment-key spend for this UTC month reached the budget. */
export class AiBudgetExceededError extends Error {
  readonly code = "ai_budget_exceeded";
  constructor() {
    super("ai_budget_exceeded");
    this.name = "AiBudgetExceededError";
  }
}

/** Either limit error: callers rethrow it instead of treating it as a failed read. */
export function isAiLimitError(
  error: unknown,
): error is AiBudgetExceededError | AiConfigError {
  return (
    error instanceof AiBudgetExceededError || error instanceof AiConfigError
  );
}

/** A budget is set but a deployment model has no price: the spend cannot be counted. */
export class AiConfigError extends Error {
  readonly code = "ai_config";
  constructor() {
    super("ai_config");
    this.name = "AiConfigError";
  }
}
