import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getSession } from "@/lib/session";
import { renderInvoicePdf } from "@/lib/invoicing";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";

const log = createLogger("invoice-pdf-route");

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

  const done = log.time("pdf-generate");

  try {
    const rendered = await renderInvoicePdf(session.org.id, id);

    if (!rendered) {
      log.warn("invoice not found", {
        requestId,
        invoiceId: id,
        orgId: session.org.id,
      });
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    done("pdf generated", {
      requestId,
      invoiceId: id,
      orgId: session.org.id,
      ...rendered.meta,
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
    log.error("pdf generation failed", {
      requestId,
      invoiceId: id,
      orgId: session.org.id,
      errorName,
      errorMessage,
    });
    return NextResponse.json(
      {
        error: "PDF generation failed. Please try again.",
        requestId,
      },
      { status: 500 },
    );
  }
}
