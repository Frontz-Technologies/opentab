"use server";

import { eq } from "drizzle-orm";
import { userPreferences } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  updateUserPreferencesSchema,
  type UpdateUserPreferencesInput,
} from "@/lib/entities";
import { getSession } from "@/lib/session";
import { authorize, FORBIDDEN } from "@/lib/permissions";

export async function getUserPreferences() {
  const session = await getSession();
  if (!session) return null;

  const [prefs] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, session.user.id));

  return prefs ?? null;
}

export async function upsertUserPreferences(input: UpdateUserPreferencesInput) {
  const principal = await authorize("self.manage");
  if (!principal) return { success: false as const, error: FORBIDDEN };

  const data = updateUserPreferencesSchema.parse(input);

  const [existing] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, principal.userId));

  if (existing) {
    const [updated] = await db
      .update(userPreferences)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(userPreferences.userId, principal.userId))
      .returning();
    return { success: true as const, preferences: updated };
  }

  const [created] = await db
    .insert(userPreferences)
    .values({ ...data, userId: principal.userId })
    .returning();
  return { success: true as const, preferences: created };
}
