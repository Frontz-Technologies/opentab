import { jsonSchema, tool, zodSchema } from "ai";
import type { z } from "zod";

const LINE_FIELD_REASON: Record<string, string> = {
  name: "is missing, blank or longer than 255 characters",
  quantity:
    "is missing or not a plain number with at most 4 decimals (zero is allowed, negatives are not)",
  unitPrice:
    "is missing or not a plain amount with at most 2 decimals (zero is allowed, negatives are not)",
  taxRate:
    "is missing or not a plain percentage with at most 2 decimals (zero is allowed, negatives are not)",
};

/**
 * What the model reads when its input is refused: each wrong line and field,
 * by the number the user sees, and what to do. No value is guessed for it.
 */
export function describeToolInputIssues(issues: z.core.$ZodIssue[]): string {
  const lines = new Set<string>();
  for (const issue of issues) {
    const [list, index, field] = issue.path;
    const reason = typeof field === "string" && LINE_FIELD_REASON[field];
    lines.add(
      list === "items" && typeof index === "number" && reason
        ? `Line ${index + 1}: ${field} ${reason}.`
        : `${issue.path.join(".") || "input"}: ${issue.message}.`,
    );
  }
  return [
    ...lines,
    "Nothing was created. Ask the user for the missing or wrong values; do not guess them.",
  ].join("\n");
}

/**
 * Wrapper around AI SDK tool() for Zod v4 type incompatibility. zodSchema()
 * works at runtime, but TS overload resolution fails. A refused input becomes
 * an error text that names the line and the field, so the model asks the user.
 */
export function defineTool<T extends z.ZodType>(options: {
  description: string;
  parameters: T;
  execute: (args: z.infer<T>) => Promise<unknown>;
}) {
  const base = zodSchema(options.parameters);
  const inputSchema = jsonSchema(() => base.jsonSchema as never, {
    validate: async (value) => {
      const result = await options.parameters.safeParseAsync(value);
      return result.success
        ? { success: true, value: result.data }
        : {
            success: false,
            error: new Error(describeToolInputIssues(result.error.issues)),
          };
    },
  });
  return (tool as Function)({
    description: options.description,
    inputSchema,
    execute: options.execute,
  });
}
