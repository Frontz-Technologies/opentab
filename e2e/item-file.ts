import { createHash } from "node:crypto";

type Sql = (
  strings: TemplateStringsArray,
  ...values: (string | number | boolean | null)[]
) => PromiseLike<Record<string, unknown>[]>;

/**
 * The `file` row an inbox item points at. Without bytes unless `stored`; the
 * same hash in one organisation gives the same row.
 */
export async function seedItemFile(
  sql: Sql,
  file: {
    orgId: string;
    name: string;
    storageKey?: string;
    sha256?: string;
    size?: number;
    stored?: boolean;
  },
): Promise<string> {
  const sha256 =
    file.sha256 ??
    createHash("sha256").update(`${file.orgId}/${file.name}`).digest("hex");
  const [row] = await sql`
    INSERT INTO file (org_id, storage_key, sha256, mime_type, size,
      original_name, stored_at)
    VALUES (${file.orgId}, ${file.storageKey ?? `${file.orgId}/files/${sha256}.pdf`},
      ${sha256}, 'application/pdf', ${file.size ?? 10}, ${file.name},
      ${file.stored ? new Date().toISOString() : null})
    ON CONFLICT (org_id, sha256) DO UPDATE SET last_used_at = now()
    RETURNING id`;
  return String(row.id);
}
