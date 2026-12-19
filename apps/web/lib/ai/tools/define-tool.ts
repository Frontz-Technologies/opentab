import { tool, zodSchema } from "ai";
import type { z } from "zod";

/**
 * Wrapper around AI SDK tool() for Zod v4 type incompatibility. zodSchema()
 * works at runtime, but TS overload resolution fails.
 */
export function defineTool<T extends z.ZodType>(options: {
  description: string;
  parameters: T;
  execute: (args: z.infer<T>) => Promise<unknown>;
}) {
  return (tool as Function)({
    description: options.description,
    inputSchema: zodSchema(options.parameters),
    execute: options.execute,
  });
}
