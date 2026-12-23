import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import type { ExecutionContext, HookScope } from "./context";

/** The real connection behind each `db: "none"` stand-in, for `scopeFor`. */
const realDbOf = new WeakMap<Db, Db>();
export function noDb(real: Db): Db {
  const refusing = new Proxy({} as Db, {
    get() {
      throw new Error("this capability has db none: use ctx.inOrg");
    },
  });
  realDbOf.set(refusing, real);
  return refusing;
}

export function scopeFor(ctx: ExecutionContext): HookScope {
  return {
    inOrg: (fn) =>
      inOrg({ orgId: ctx.principal.orgId, userId: ctx.principal.userId }, fn, {
        base: realDbOf.get(ctx.db) ?? ctx.db,
      }),
  };
}
