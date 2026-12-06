export type AiStreamState =
  | { type: "system"; threadId: string }
  | { type: "textDelta"; text: string }
  | { type: "toolCall"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "toolResult";
      toolCallId: string;
      toolName: string;
      result: unknown;
    }
  | {
      type: "confirmation";
      toolCallId: string;
      toolName: string;
      summary: unknown;
    }
  | { type: "error"; message: string }
  | { type: "done" };

/** Error text the chat route sends for a failed stream; the UI matches it. */
export const AI_STREAM_FAILURE_TEXT = "AI request failed";
