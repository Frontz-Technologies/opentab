import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import type { ExecutionContext, HookScope } from "./context";

/** The real connection behind each `db: "none"` stand-in, for `scopeFor`. */
const realDbOf = new WeakMap<Db, Db>();
function refusingDb(message: string): Db {
  return new Proxy({} as Db, {
    get() {
      throw new Error(message);
    },
  });
}

/** `ctx.db` of a context that names no pool: it refuses every query. */
export const unopened = refusingDb("no scope is open: use ctx.inOrg");

/** The pool `ctx.db` stands for; undefined means the app pool. */
export function baseOf(db: Db): Db | undefined {
  const real = realDbOf.get(db) ?? db;
  return real === unopened ? undefined : real;
}

export function noDb(real: Db): Db {
  const refusing = refusingDb("this capability has db none: use ctx.inOrg");
  realDbOf.set(refusing, real);
  return refusing;
}

export function scopeFor(ctx: ExecutionContext): HookScope {
  return {
    inOrg: (fn) =>
      inOrg({ orgId: ctx.principal.orgId, userId: ctx.principal.userId }, fn, {
        base: baseOf(ctx.db),
      }),
  };
}
