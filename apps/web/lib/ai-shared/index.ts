// Avoids lib/ai so MCP routes and CLI scripts run under plain tsx. Keep
// server-only code out of this module.

/** Error text the chat route sends for a failed stream; the UI matches it. */
export const AI_STREAM_FAILURE_TEXT = "AI request failed";

/** Error text the chat route sends when the monthly AI budget is used up. */
export const AI_BUDGET_EXCEEDED_TEXT = "ai_budget_exceeded";

/** Error text the chat route sends when a demo organisation has no AI budget. */
export const AI_DEMO_UNAVAILABLE_TEXT = "ai_demo_unavailable";

/** Error text the chat route sends when the chosen model has no price. */
export const AI_CONFIG_TEXT = "ai_config";

/**
 * Error text the chat route sends for a tool call whose input was refused.
 * The model reads the reason and corrects itself, so the UI shows nothing.
 */
export const AI_INPUT_REFUSED_TEXT = "ai_input_refused";

/**
 * Error text the chat route sends when an approved draft names a contact that
 * is gone. The card says so in the user's language; it is not a failure.
 */
export const AI_CONTACT_GONE_TEXT = "ai_contact_gone";
