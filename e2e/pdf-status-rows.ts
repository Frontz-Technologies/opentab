import { createRequire } from "node:module";
import path from "node:path";
import { seedBills } from "./bills";

// `postgres` belongs to packages/db, not the root; same loading as global-setup.
function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the PDF status rows");
  return url;
}

/**
 * Books a bill for the test user's organisation and a linked myDATA
 * document in the given PDF state, so the status row can be shown without any
 * download. The document has no provider link, so nothing can reach a network.
 * Returns the bill id.
 */
export async function seedExpenseWithPdfState(
  email: string,
  pdfState: string,
  tag: string,
): Promise<string> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [membership] = await sql`
      select m.org_id from org_membership m
      join "user" u on u.id = m.user_id
      where u.email = ${email}`;
    if (!membership) throw new Error("[e2e] test user has no organisation");
    const orgId = membership.org_id as string;
    const [billId] = seedBills({ orgId }, [
      {
        supplier: `PDF status ${tag}`,
        number: `PDF-${tag}`,
        date: "2026-01-15",
        net: "10.00",
        origin: "integration",
      },
    ]);
    await sql`
      insert into inbound_document
        (org_id, country_code, kind, direction, external_ref, status,
         document_id, raw_payload_json, pdf_state, pdf_attempts)
      values
        (${orgId}, 'GR', 'invoice', 'purchase', ${`e2e-pdf-${tag}`}, 2, ${billId},
         '{}'::jsonb, ${pdfState}, ${pdfState === "failed" ? 5 : 0})`;
    return billId;
  } finally {
    await sql.end();
  }
}
