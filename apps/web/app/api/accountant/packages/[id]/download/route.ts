import { Readable } from "stream";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getPackageForDownload } from "@/lib/accountant-package";
import { isMissingFileError } from "@/lib/expenses";
import { createLogger } from "@/lib/logging";
import { inOrg } from "@/lib/tenancy";
import { attachmentDisposition } from "@/lib/content-disposition";
import { getFileStream } from "@/lib/storage";

const log = createLogger("accountant-package-download");

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const pkg = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    (db) => getPackageForDownload(session.org.id, id, db),
    { readOnly: true },
  );
  if (!pkg) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const stream = await getFileStream(pkg.filePath, { toBrowser: true });
    return new NextResponse(
      Readable.toWeb(stream) as unknown as ReadableStream,
      {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": attachmentDisposition(
            `opentab-${pkg.period}.zip`,
          ),
          "Cache-Control": "private, no-store",
        },
      },
    );
  } catch (err) {
    if (isMissingFileError(err)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    log.error("package download failed", {
      orgId: session.org.id,
      packageId: pkg.id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "Download failed" }, { status: 500 });
  }
}
