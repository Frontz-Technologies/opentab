import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { activities } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ENTITY_TYPE } from "@/lib/entities";
import { SHARE_EVENT } from "./share-audit";

const MAX_EMAILS_PER_PACKAGE = 3;
const MAX_EMAILS_PER_ORG_PER_HOUR = 10;

export type EmailReservation =
  { ok: true; id: string } | { ok: false; reason: "packageLimit" | "orgLimit" };

/**
 * Reserves one email slot before sending; the audit row is the count. Per-org
 * lock guards check+insert; two sends can't both take the last slot. Release
 * the slot if the send fails. A command passes its transaction as `conn`.
 */
export async function reserveEmailSlot(
  input: {
    orgId: string;
    userId: string;
    packageId: string;
    recipient: string;
  },
  conn: Db = db,
): Promise<EmailReservation> {
  return conn.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`share-email:${input.orgId}`}, 0))`,
    );
    const sent = and(
      eq(activities.orgId, input.orgId),
      eq(activities.entityType, ENTITY_TYPE.ACCOUNTANT_PACKAGE),
      eq(activities.type, SHARE_EVENT.EMAILED),
    );

    const [forPackage] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(activities)
      .where(and(sent, eq(activities.entityId, input.packageId)));
    if (forPackage.n >= MAX_EMAILS_PER_PACKAGE) {
      return { ok: false, reason: "packageLimit" } as const;
    }

    const [forOrg] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(activities)
      .where(
        and(sent, gt(activities.createdAt, sql`now() - interval '1 hour'`)),
      );
    if (forOrg.n >= MAX_EMAILS_PER_ORG_PER_HOUR) {
      return { ok: false, reason: "orgLimit" } as const;
    }

    const [row] = await tx
      .insert(activities)
      .values({
        orgId: input.orgId,
        entityType: ENTITY_TYPE.ACCOUNTANT_PACKAGE,
        entityId: input.packageId,
        userId: input.userId,
        type: SHARE_EVENT.EMAILED,
        payload: { recipient: input.recipient },
        isSystem: false,
      })
      .returning({ id: activities.id });
    return { ok: true, id: row.id } as const;
  });
}

/** Gives a slot back after a failed send. Scoped by org. */
export async function releaseEmailSlot(
  orgId: string,
  reservationId: string,
  conn: Db = db,
): Promise<void> {
  await conn
    .delete(activities)
    .where(and(eq(activities.id, reservationId), eq(activities.orgId, orgId)));
}
