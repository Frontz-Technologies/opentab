import type { z } from "zod";
import type { Permission } from "@/lib/permissions";
import type { ExecutionContext, HandlerContext } from "./context";
import type { Facts } from "./diff";

export type Operation =
  "search" | "get" | "create" | "update" | "delete" | "act";
export type Risk = "R0" | "R1" | "R2" | "R3";
export type Surface = "web" | "agent" | "mcp" | "job";

/** The record a write changed. Null as the id when unsure: typed text must not stay. */
export type AuditRef = {
  entityId: string | null;
  /** What the id is, where it is not the definition's entity. */
  entity?: string;
  /** The causing inbox item, where the input does not name it (`cause`). */
  inboxItemId?: string | null;
};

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
  /**
   * What an MCP client is told, where it differs from chat: a client has no
   * system prompt, so the description carries what to do, and the declared
   * output lists only what the handler returns on that channel.
   */
  mcp?: { description?: string; output?: z.ZodType };
  /** R0 read; R1 internal reversible write; R2 asks always; R3 web only. */
  risk: Risk;
  permission: Permission;
  surfaces: readonly Surface[];
  isAvailable?: (ctx: ExecutionContext) => boolean | Promise<boolean>;
  /** false when the handler must call an outside service before it writes. */
  dryRun?: boolean;
  /**
   * "none": the handler calls an outside service and needs no database. It
   * runs with no tenant transaction, and `ctx.db` and the shared db throw.
   * Short database work goes through `ctx.inOrg(db => ...)`. Reads only.
   */
  db?: "none";
  /**
   * The input holds a secret (a password, an API key). The audit row then
   * stores no input hash: a keyed hash of a weak secret can be guessed, and
   * audit rows are kept for good. Web only.
   */
  secretInput?: true;
  /** The output holds a secret shown once: a keyed call is refused. Web only. */
  secretOutput?: true;
};

export type CapabilityDef<
  I extends z.ZodObject,
  O extends z.ZodType,
  P = undefined,
> = CapabilityShape & {
  input: I;
  output: O;
  /**
   * An outside lookup (DNS, a network call) the handler needs, done before
   * any transaction opens: it runs after the permission and input checks, has
   * no db, and its result is the handler's third argument. It gets the id of
   * the organisation, as the key for its share of outside lookups. It only
   * looks things up and changes nothing outside. Not for a
   * `db: "none"` capability, which has no transaction already.
   */
  prepare?: (input: z.output<I>, orgId: string) => Promise<P>;
  revalidate?: (input: z.output<I>, output: z.output<O>) => RevalidateTarget[];
  /** What the audit row of a finished call names; null (job calls only): nothing changed, no row. */
  audit?: (input: z.output<I>, output: z.output<O>) => AuditRef | null;
  /** What a refusal row names, for an `audit` command: its output never came. */
  refused?: (input: z.output<I>) => AuditRef;
  /** The inbox item behind the call, from the input: a refusal row names it too. */
  cause?: (input: z.output<I>) => string;
  /**
   * The fields a user sees for this write, flat, without ids, times or
   * assigned numbers: the record before (no `output`) and after (with it).
   * The executor calls it in the transaction, in the dry run and in the run;
   * the difference is what the user approves. Lock the row it reads. `before`
   * is what the call without `output` returned, given to the call after the
   * write. A name that starts with `_` is compared but never shown.
   */
  facts?: (
    ctx: HandlerContext,
    input: z.output<I>,
    output?: z.output<O>,
    before?: Facts,
  ) => Promise<Facts>;
  /** Names of facts (`prefix*` for a group) that are always in the diff, changed or not: context the approval covers. */
  shown?: readonly string[];
  handler: (
    ctx: HandlerContext,
    input: z.output<I>,
    prepared: P,
  ) => Promise<z.output<O>>;
};

/** A path to refresh, or a path whose layouts are refreshed too. */
type RevalidateTarget = string | { path: string; layout: true };

/** A definition with its types erased, as the registry holds it. */
export type Capability = CapabilityShape & {
  input: z.ZodObject;
  output: z.ZodType;
  revalidate?: (input: unknown, output: unknown) => RevalidateTarget[];
  audit?: (input: unknown, output: unknown) => AuditRef | null;
  refused?: (input: unknown) => AuditRef;
  cause?: (input: unknown) => string;
  prepare?: (input: unknown, orgId: string) => Promise<unknown>;
  facts?: (
    ctx: HandlerContext,
    input: unknown,
    output?: unknown,
    before?: Facts,
  ) => Promise<Facts>;
  shown?: readonly string[];
  /** Receives input already parsed with `input`, and what `prepare` returned. */
  handler: (
    ctx: HandlerContext,
    input: unknown,
    prepared: unknown,
  ) => Promise<unknown>;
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
  P = undefined,
>(def: CapabilityDef<I, O, P> & { name: N }): NamedCapability<N, z.output<O>> {
  return {
    ...def,
    revalidate: def.revalidate
      ? (input, output) =>
          def.revalidate!(input as z.output<I>, output as z.output<O>)
      : undefined,
    audit: def.audit
      ? (input, output) =>
          def.audit!(input as z.output<I>, output as z.output<O>)
      : undefined,
    refused: def.refused
      ? (input) => def.refused!(input as z.output<I>)
      : undefined,
    cause: def.cause ? (input) => def.cause!(input as z.output<I>) : undefined,
    prepare: def.prepare
      ? (input, orgId) => def.prepare!(input as z.output<I>, orgId)
      : undefined,
    facts: def.facts
      ? (ctx, input, output, before) =>
          def.facts!(ctx, input as z.output<I>, output as z.output<O>, before)
      : undefined,
    handler: (ctx, input, prepared) =>
      def.handler(ctx, input as z.output<I>, prepared as P),
  };
}
