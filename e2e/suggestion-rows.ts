import { createRequire } from "node:module";
import path from "node:path";
import { seedItemFile } from "./item-file";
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
  if (!url) throw new Error("[e2e] no database url for the suggestion rows");
  return url;
}

export const SUGGESTION = {
  olderNumber: "SUG-OLD",
  fileName: "suggestion-record.pdf",
};

/**
 * Seeds one "Possibly the same as" card for the user's organisation: an older
 * bill, a draft booked from a record with no number (the record is linked
 * to it and its file is on it) and the card. `tag` keeps two seeds apart.
 * Returns the draft's and the older bill's numbers.
 */
export async function seedSuggestion(
  email: string,
  tag: string,
  draftTotal = "100.00",
): Promise<{ older: string; draft: string }> {
  const postgres = loadPostgres();
  const sql = postgres(databaseUrl(), { max: 1, onnotice: () => {} });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;
    const older = `${SUGGESTION.olderNumber}-${tag}`;
    const draft = `E2E-${tag}-NEW`;
    const fileKey = `${orgId}/sources/sug-${tag}.pdf`;
    const sha = tag === "A" ? "c" : "d";

    const [olderId, draftId] = seedBills({ orgId }, [
      {
        supplier: "Suggest Supplier",
        number: older,
        date: "2031-05-07",
        net: "100.00",
      },
      {
        supplier: "Suggest Supplier",
        number: draft,
        date: "2031-05-10",
        net: draftTotal,
        origin: "integration",
        file: { storageKey: fileKey, name: SUGGESTION.fileName, sha256: sha },
      },
    ]);
    // The card names the version of the draft it was made for.
    await sql`
      UPDATE document SET updated_at = '2031-05-10T10:00:00.000Z'
      WHERE id = ${draftId}`;
    const fileId = await seedItemFile(sql, {
      orgId,
      name: SUGGESTION.fileName,
      storageKey: fileKey,
      sha256: sha.repeat(64),
      stored: true,
    });
    const [record] = await sql`
      INSERT INTO inbox_item (org_id, kind, source,
        direction, external_ref, counterparty_name, amount, currency,
        issue_date, status, document_id, link_method, file_id)
      VALUES (${orgId}, 'bill', 'mydata_received', 'purchase',
        ${`SEED-SUG-${tag}`}, 'Suggest Supplier', ${draftTotal}, 'EUR',
        '2031-05-10', 2, ${draftId}, 'new', ${fileId})
      RETURNING id`;
    await sql`
      INSERT INTO document_flag (org_id, kind, document_id, related_document_id,
        inbox_item_id, detail_json)
      VALUES (${orgId}, 'suggested_match', ${draftId}, ${olderId},
        ${record.id},
        ${sql.json({ documentAmount: draftTotal, canonicalAmount: "100.00", reason: "suggested", draftUpdatedAt: "2031-05-10T10:00:00.000Z" })})`;
    return { older, draft };
  } finally {
    await sql.end();
  }
}
