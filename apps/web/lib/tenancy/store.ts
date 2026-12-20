import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "@opentab/db";

/** The open tenant transaction of the current async call chain. */
export type ActiveTenant = { orgId: string; userId: string | null; db: Db };

export const store = new AsyncLocalStorage<ActiveTenant>();

/** The open tenant scope, or undefined outside one. */
export function currentTenant(): ActiveTenant | undefined {
  return store.getStore();
}
