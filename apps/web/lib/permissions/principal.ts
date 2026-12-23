import type { Role } from "./permissions";

/** Who acts: the same shape for a signed-in user, a connected app or a job. */
export type Principal = {
  orgId: string;
  userId: string;
  role: Role;
  /** The shared demo account: see `demo-limits.ts`. */
  demo?: boolean;
};
