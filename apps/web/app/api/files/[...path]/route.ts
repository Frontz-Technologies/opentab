import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getFile, getPresignedUrl } from "@/lib/expenses/file-storage";
import { isOrgStorageKey } from "@/lib/storage";

/** The types a page may show; never HTML or SVG. */
const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { path } = await params;
  const relativePath = path.join("/");

  // Only well-formed keys of the caller's org. A bad key gets the same
  // answer as a missing file.
  if (!isOrgStorageKey(session.org.id, relativePath)) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  const ext = relativePath.split(".").pop()?.toLowerCase() ?? "";
  // `?preview`: a page reads or shows the bytes itself, so they come from our
  // origin: a redirect to the storage would need its CORS set up.
  const preview = request.nextUrl.searchParams.has("preview");
  if (preview && !MIME_TYPES[ext]) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  try {
    // S3 mode: redirect to presigned URL
    const presignedUrl = preview
      ? null
      : await getPresignedUrl(relativePath, 3600);
    if (presignedUrl) {
      return NextResponse.redirect(presignedUrl);
    }

    // Local mode and previews: serve file bytes directly
    const buffer = await getFile(relativePath);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        ...(preview && {
          "Content-Security-Policy": "default-src 'none'; sandbox",
        }),
      },
    });
  } catch {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}
