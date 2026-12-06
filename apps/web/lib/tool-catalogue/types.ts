import type { z } from "zod";
import type { Db } from "@opentab/db";

/**
 * Who is asking and when. Built on the server from the session (or an MCP
 * token) and closed over by the adapters; it is never part of the input a
 * model can send.
 */
export type ToolContext = {
  orgId: string;
  userId: string;
  role: "owner" | "admin" | "member" | "accountant";
  countryCode: string | null;
  locale: string;
  /** The organisation's base currency; every amount is in it. */
  baseCurrency: string;
  /** IANA zone used to decide what "today" is. */
  timeZone: string;
  /** Clock. Only tests override it. */
  now: () => Date;
  /** Database. Only tests override it; production uses the shared pool. */
  db?: Db;
};

type ToolAnnotations = {
  readOnlyHint: true;
  openWorldHint: false;
  idempotentHint: true;
};

export type ToolDefinition<I extends z.ZodObject, O extends z.ZodObject> = {
  /** snake_case verb_noun, unique in the registry. */
  name: string;
  title: string;
  description: string;
  /** Every field optional or defaulted, so `{}` is valid. */
  inputSchema: I;
  /** An object, because MCP `structuredContent` must be one. */
  outputSchema: O;
  annotations: ToolAnnotations;
  handler: (ctx: ToolContext, input: z.output<I>) => Promise<z.output<O>>;
};

/** A definition with its types erased, as the registry and adapters hold it. */
export type CatalogueTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  outputSchema: z.ZodObject;
  annotations: ToolAnnotations;
  /** Receives input already parsed with `inputSchema`. */
  handler: (ctx: ToolContext, input: unknown) => Promise<unknown>;
};

/** Checks a definition at compile time and erases its types. */
export function defineCatalogueTool<
  I extends z.ZodObject,
  O extends z.ZodObject,
>(def: ToolDefinition<I, O>): CatalogueTool {
  return {
    ...def,
    handler: (ctx, input) => def.handler(ctx, input as z.output<I>),
  };
}

export type ToolErrorCode =
  | "invalid_input"
  | "invalid_output"
  | "failed"
  | "output_too_large";

/** Failure a caller can show to a user or a model. Message has no secrets. */
export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "ToolError";
  }
}
