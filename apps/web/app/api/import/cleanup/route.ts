import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { deleteTempFile } from "@/lib/expenses/file-storage";
import { isValidImportId } from "@/lib/import/import-id";

// Cleanup endpoint for the import wizard's beforeunload sendBeacon POST. Server
// Actions require a CSRF action header that sendBeacon can't send.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (session.role !== "owner" && session.role !== "admin") {
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  let body: { importId?: string };
  try {
    body = (await req.json()) as { importId?: string };
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (!isValidImportId(body.importId)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const key = `${session.org.id}/imports/tmp/${body.importId}.csv`;
  await deleteTempFile(key);
  return NextResponse.json({ ok: true });
}
