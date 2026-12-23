import { eq } from "drizzle-orm";
import { users } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { DEMO_USER } from "./data-pool";
import { isDemoModeEnabled } from "./reset";

/**
 * The demo account works only while the demo is on. It is the one user with
 * the demo email: an organisation holding sample data (`isDemo`) says nothing
 * about its users, so no other user is affected.
 */
export function isDemoAccountClosed(email: string | null | undefined): boolean {
  return (
    !isDemoModeEnabled() &&
    typeof email === "string" &&
    email.trim().toLowerCase() === DEMO_USER.email
  );
}

/** `isDemoAccountClosed` for a user id; reads the email only while the demo is off. */
export async function isDemoUserClosed(
  userId: string,
  db: Db,
): Promise<boolean> {
  if (isDemoModeEnabled()) return false;
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return isDemoAccountClosed(row?.email);
}
