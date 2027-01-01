import { NextResponse } from "next/server";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { documents, activities, users } from "@opentab/db/schema";
import { getSession } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { activitiesToCsv } from "@/lib/activities/csv";
import { ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";

const log = createLogger("document-activity-csv");

/** The kinds with an activity file, and how the file of a draft is named. */
const DRAFT_NAMES: Record<string, string> = {
  invoice: "draft",
  credit_note: "draft-cn",
};

/** The activity file of one invoice or credit note of the signed-in organisation. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const orgId = session.org.id;

  const found = await inOrg(
    { orgId, userId: session.user.id },
    async (db) => {
      const [document] = await db
        .select({
          id: documents.id,
          kind: documents.kind,
          number: documents.number,
        })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.orgId, orgId),
            inArray(documents.kind, Object.keys(DRAFT_NAMES)),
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
            eq(activities.orgId, orgId),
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
  log.info("activity csv generated", {
    documentId: id,
    orgId,
    rowCount: rows.length,
  });

  const draft = DRAFT_NAMES[document.kind];
  return new NextResponse(activitiesToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": attachmentDisposition(
        `activity-${document.number ?? `${draft}-${document.id.slice(0, 8)}`}.csv`,
      ),
    },
  });
}
