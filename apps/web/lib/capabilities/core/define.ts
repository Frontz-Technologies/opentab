import type { z } from "zod";
import type { Permission } from "@/lib/permissions";
import type { ExecutionContext, HandlerContext } from "./context";

export type Operation =
  "search" | "get" | "create" | "update" | "delete" | "act";
export type Risk = "R0" | "R1" | "R2" | "R3";
export type Surface = "web" | "agent" | "mcp" | "job";

type CapabilityShape = {
  /** snake_case verb_noun; a stable id for audit, MCP and evals. */
  name: string;
  entity: string;
  operation: Operation;
  /** Set when `operation` is "act". */
  action?: string;
  /** read: run on the shared db, no transaction. write: one transaction. */
  effect: "read" | "write";
  /** Set when `operation` is "act": takes an `id` or not. */
  target?: "record" | "entity";
  title: string;
  description: string;
  /** R0 read; R1 internal reversible write; R2 asks always; R3 web only. */
  risk: Risk;
  permission: Permission;
  surfaces: readonly Surface[];
  isAvailable?: (ctx: ExecutionContext) => boolean | Promise<boolean>;
  /** false when the handler must call an outside service before it writes. */
  dryRun?: boolean;
  /**
   * "none" (a read only): no transaction is open while the handler runs, so it
   * may call an outside service. `ctx.db` refuses use; the handler wraps each
   * short piece of database work in `ctx.inOrg`. Default "tenant".
   */
  db?: "tenant" | "none";
};

export type CapabilityDef<
  I extends z.ZodObject,
  O extends z.ZodType,
> = CapabilityShape & {
  input: I;
  output: O;
  revalidate?: (input: z.output<I>, output: z.output<O>) => string[];
  handler: (ctx: HandlerContext, input: z.output<I>) => Promise<z.output<O>>;
};

/** A definition with its types erased, as the registry holds it. */
export type Capability = CapabilityShape & {
  input: z.ZodObject;
  output: z.ZodType;
  revalidate?: (input: unknown, output: unknown) => string[];
  /** Receives input already parsed with `input`. */
  handler: (ctx: HandlerContext, input: unknown) => Promise<unknown>;
};

/**
 * A registered definition. The name and the output type stay in the type, so
 * `runAction` can type its result by name; `outputType` never exists at run time.
 */
export type NamedCapability<N extends string, Out> = Capability & {
  readonly name: N;
  readonly outputType?: Out;
};

/** Checks a definition at compile time and erases its input and handler types. */
export function defineCapability<
  N extends string,
  I extends z.ZodObject,
  O extends z.ZodType,
>(def: CapabilityDef<I, O> & { name: N }): NamedCapability<N, z.output<O>> {
  return {
    ...def,
    revalidate: def.revalidate
      ? (input, output) =>
          def.revalidate!(input as z.output<I>, output as z.output<O>)
      : undefined,
    handler: (ctx, input) => def.handler(ctx, input as z.output<I>),
  };
}
