import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { documents, activities, users } from "@opentab/db/schema";
import { and, eq, asc, isNull } from "drizzle-orm";
import { activitiesToCsv } from "@/lib/activities/csv";
import { ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";
import { inOrg } from "@/lib/tenancy";

const KINDS = {
  invoice: {
    log: createLogger("invoice-activity-csv"),
    message: "activity csv generated",
    idKey: "invoiceId",
    draft: "draft",
  },
  credit_note: {
    log: createLogger("credit-note-activity-csv"),
    message: "credit note activity csv generated",
    idKey: "creditNoteId",
    draft: "draft-cn",
  },
};

/** The activity file of one invoice or credit note of the signed-in organisation. */
export async function saleActivityCsv(
  kind: keyof typeof KINDS,
  id: string,
): Promise<NextResponse> {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const found = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    async (db) => {
      const [document] = await db
        .select({ id: documents.id, number: documents.number })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.orgId, session.org.id),
            eq(documents.kind, kind),
            isNull(documents.deletedAt),
          ),
        );
      if (!document) return null;

      const rows = await db
        .select({
          createdAt: activities.createdAt,
          type: activities.type,
          payload: activities.payload,
          actorEmail: users.email,
        })
        .from(activities)
        .leftJoin(users, eq(activities.userId, users.id))
        .where(
          and(
            eq(activities.entityType, ENTITY_TYPE.DOCUMENT),
            eq(activities.entityId, id),
            eq(activities.orgId, session.org.id),
          ),
        )
        .orderBy(asc(activities.createdAt));
      return { document, rows };
    },
    { readOnly: true },
  );
  if (!found) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const { document, rows } = found;

  const { log, message, idKey, draft } = KINDS[kind];
  log.info(message, {
    [idKey]: id,
    orgId: session.org.id,
    rowCount: rows.length,
  });

  return new NextResponse(activitiesToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": attachmentDisposition(
        `activity-${document.number ?? `${draft}-${document.id.slice(0, 8)}`}.csv`,
      ),
    },
  });
}
