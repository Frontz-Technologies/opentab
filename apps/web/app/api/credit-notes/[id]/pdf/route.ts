import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getSession } from "@/lib/session";
import { renderCreditNotePdf } from "@/lib/invoicing";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";

const log = createLogger("credit-note-pdf-route");

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const requestId = randomUUID();
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const done = log.time("credit-note-pdf-generate");

  try {
    const rendered = await renderCreditNotePdf(session.org.id, id);

    if (!rendered) {
      log.warn("credit note not found", {
        requestId,
        creditNoteId: id,
        orgId: session.org.id,
      });
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    done("credit note pdf generated", {
      requestId,
      creditNoteId: id,
      orgId: session.org.id,
      itemCount: rendered.meta.itemCount,
      htmlBytes: rendered.meta.htmlBytes,
      pdfBytes: rendered.pdf.length,
    });

    return new NextResponse(new Uint8Array(rendered.pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": attachmentDisposition(rendered.filename),
      },
    });
  } catch (err) {
    const errorName = err instanceof Error ? err.name : "Unknown";
    const errorMessage = err instanceof Error ? err.message : String(err);
    log.error("credit note pdf failed", {
      requestId,
      creditNoteId: id,
      orgId: session.org.id,
      errorName,
      errorMessage,
    });
    return NextResponse.json(
      { error: "PDF generation failed. Please try again.", requestId },
      { status: 500 },
    );
  }
}
