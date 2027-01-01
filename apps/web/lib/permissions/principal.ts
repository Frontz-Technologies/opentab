import type { Role } from "./permissions";

/** Who acts: the same shape for a signed-in user, a connected app or a job. */
export type Principal = {
  orgId: string;
  /** Null for a background job. */
  userId: string | null;
  role: Role;
  /** The shared demo account: see `demo-limits.ts`. */
  demo: boolean;
};
