import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { db } from "@/lib/db";
import { invoices, documents, activities, users } from "@opentab/db/schema";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { and, eq, asc, isNull } from "drizzle-orm";
import { activitiesToCsv } from "@/lib/activities/csv";
import { ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";

const log = createLogger("invoice-activity-csv");

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const fromDocument = DOCUMENT_READ_KINDS.includes("invoice");
  const [invoice] = fromDocument
    ? await db
        .select({ id: documents.id, invoiceNumber: documents.number })
        .from(documents)
        .where(
          and(
            eq(documents.id, id),
            eq(documents.orgId, session.org.id),
            eq(documents.kind, "invoice"),
            isNull(documents.deletedAt),
          ),
        )
    : await db
        .select({
          id: invoices.id,
          invoiceNumber: invoices.invoiceNumber,
        })
        .from(invoices)
        .where(and(eq(invoices.id, id), eq(invoices.orgId, session.org.id)));

  if (!invoice) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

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
        eq(
          activities.entityType,
          fromDocument ? ENTITY_TYPE.DOCUMENT : ENTITY_TYPE.INVOICE,
        ),
        eq(activities.entityId, id),
        eq(activities.orgId, session.org.id),
      ),
    )
    .orderBy(asc(activities.createdAt));

  log.info("activity csv generated", {
    invoiceId: id,
    orgId: session.org.id,
    rowCount: rows.length,
  });

  const csv = activitiesToCsv(
    rows.map((r) => ({
      createdAt: r.createdAt,
      actorEmail: r.actorEmail,
      type: r.type,
      payload: r.payload,
    })),
  );

  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": attachmentDisposition(
        `activity-${invoice.invoiceNumber ?? `draft-${invoice.id.slice(0, 8)}`}.csv`,
      ),
    },
  });
}
