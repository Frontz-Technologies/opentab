import { jsonSchema, tool, zodSchema } from "ai";
import type { z } from "zod";
import { AMOUNT_TOO_LARGE_MESSAGE } from "@/lib/entities";

const LINE_FIELD_REASON: Record<string, string> = {
  name: "is missing, blank or longer than 255 characters",
  quantity:
    "is missing or not a plain number from 0 to 99,999,999 with at most 4 decimals",
  unitPrice:
    "is missing or not a plain amount from 0 to 9,999,999,999.99 with at most 2 decimals",
  taxRate:
    "is missing or not a plain percentage from 0 to 100 with at most 2 decimals",
};

const AMOUNT_TOO_LARGE_LINE =
  "the amount of the line (quantity times price, with its VAT) is too large to be stored: the most is 9,999,999,999.99.";
const AMOUNT_TOO_LARGE_TOTAL =
  "the total of all lines is too large to be stored: the most is 9,999,999,999.99.";

/** Said once, after the list: retry a bad format, ask only for what is missing. */
const WHAT_TO_DO = [
  "Nothing was created.",
  "If the user gave a value in this conversation, call the tool again with it in the right format: plain numbers (24, not 24%), dates as YYYY-MM-DD, and leave out optional fields that are empty (do not send null).",
  "Ask the user only for what is missing or unclear, in the user's language, and do not use field names.",
].join(" ");

/**
 * What the model reads when its input is refused: each wrong line and field,
 * by the number the user sees, and what to do. No value is guessed for it.
 */
function describeToolInputIssues(issues: z.core.$ZodIssue[]): string {
  const lines = new Set<string>();
  for (const issue of issues) {
    const [list, index, field] = issue.path;
    const reason = typeof field === "string" && LINE_FIELD_REASON[field];
    const tooLarge = issue.message === AMOUNT_TOO_LARGE_MESSAGE;
    lines.add(
      tooLarge && list === "items" && typeof index === "number"
        ? `Line ${index + 1}: ${AMOUNT_TOO_LARGE_LINE}`
        : tooLarge
          ? `Total: ${AMOUNT_TOO_LARGE_TOTAL}`
          : list === "items" && typeof index === "number" && reason
            ? `Line ${index + 1}: ${field} ${reason}.`
            : list === "contactId"
              ? "contactId: needs the id of an existing contact; a name is not an id. Find the contact with search_contacts and use the id from its result. Never invent an id. If several contacts match, the user chooses."
              : `${issue.path.join(".") || "input"}: ${issue.message}.`,
    );
  }
  return [...lines, WHAT_TO_DO].join("\n");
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
