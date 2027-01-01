import {
  execute,
  type CapabilityName,
  type ExecutionContext,
} from "@/lib/capabilities";

/** `@/lib/web-context` for a test: the context it gives, real capabilities. */
export function webContextMock(context: () => Promise<ExecutionContext>) {
  return {
    contextForWeb: context,
    runAction: async (
      name: CapabilityName,
      input: unknown,
      options: { idempotencyKey?: string } = {},
    ) =>
      execute(name, input, {
        ...(await context()),
        idempotencyKey: options.idempotencyKey ?? null,
      }),
  };
}
