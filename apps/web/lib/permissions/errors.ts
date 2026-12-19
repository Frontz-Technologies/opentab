/** Thrown by a void action when the caller's role lacks the permission. */
export class ForbiddenError extends Error {
  readonly code = "forbidden";

  constructor() {
    super("Forbidden");
    this.name = "ForbiddenError";
  }
}

/** Result code every action returns for a refused write. */
export const FORBIDDEN = "forbidden" as const;
