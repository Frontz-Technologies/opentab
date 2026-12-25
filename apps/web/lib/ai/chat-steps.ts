import { isStepCount } from "ai";

/** Model calls in one turn of the chat and of its evaluations. */
export const CHAT_STEPS = 12;

/**
 * `streamText` and `generateText` options that end a turn in an answer: a
 * step limit, and no tool for the last call.
 */
export function chatStepOptions() {
  return {
    stopWhen: isStepCount(CHAT_STEPS),
    prepareStep: ({ stepNumber }: { stepNumber: number }) =>
      stepNumber === CHAT_STEPS - 1
        ? { toolChoice: "none" as const }
        : undefined,
  };
}
