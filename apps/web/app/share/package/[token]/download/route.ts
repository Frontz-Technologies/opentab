import { Readable } from "stream";
import { cookies } from "next/headers";
import {
  claimDownload,
  getShareView,
  hashShareToken,
  isWellFormedToken,
  recordShareEvent,
  releaseDownload,
  SHARE_COOKIE_NAME,
  SHARE_EVENT,
  verifyShareCookie,
} from "@/lib/accountant-package";
import { createLogger } from "@/lib/logging";
import { attachmentDisposition } from "@/lib/content-disposition";
import { getFileStream } from "@/lib/storage";
import { messagePage } from "../_responses";

const log = createLogger("accountant-share-download");

type Ctx = { params: Promise<{ token: string }> };

/** The cookie check shared by GET and HEAD. Null means no access. */
async function authorise(token: string): Promise<string | null> {
  if (!isWellFormedToken(token)) return null;
  const tokenHash = hashShareToken(token);
  const value = (await cookies()).get(SHARE_COOKIE_NAME)?.value;
  return verifyShareCookie(value, tokenHash) ? tokenHash : null;
}

// HEAD answers like GET (404, 401, 410 or the headers of the download) but
// takes no download from the count: mail scanners and link previews must not
// use up the link.
export async function HEAD(_request: Request, { params }: Ctx) {
  const { token } = await params;
  if (!isWellFormedToken(token)) return new Response(null, { status: 404 });
  const tokenHash = await authorise(token);
  if (!tokenHash) return new Response(null, { status: 401 });
  if (!(await getShareView(tokenHash))) {
    return new Response(null, { status: 410 });
  }
  return new Response(null, {
    status: 200,
    headers: { "Content-Type": "application/zip" },
  });
}

export async function GET(request: Request, { params }: Ctx) {
  const { token } = await params;
  if (!isWellFormedToken(token)) return new Response(null, { status: 404 });
  const page = `/share/package/${token}`;

  const tokenHash = await authorise(token);
  if (!tokenHash) return messagePage(request, 401, page);

  // One atomic claim checks revoke, expiry, status and the download limit.
  const claim = await claimDownload(tokenHash);
  if (!claim) return messagePage(request, 410, null);

  try {
    const stream = await getFileStream(claim.filePath);
    await recordShareEvent({
      orgId: claim.orgId,
      packageId: claim.id,
      userId: null,
      type: SHARE_EVENT.DOWNLOADED,
    });
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": attachmentDisposition(
          `opentab-${claim.period}.zip`,
        ),
      },
    });
  } catch (err) {
    // The file could not be read: give the download back.
    await releaseDownload(tokenHash, claim.id);
    log.error("share download failed", {
      packageId: claim.id,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return new Response(null, { status: 500 });
  }
}
