import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import type { E2eBill, E2eOwner } from "../apps/web/scripts/e2e-bills/types";

export type { E2eBill };

/** Local runs use the e2e database; CI sets only `DATABASE_URL`. */
function databaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e] no database url for the bills");
  return url;
}

/**
 * Books bills for an organisation through the app's own writers (a child
 * process, as they are TypeScript of the web app). Returns ids in order.
 */
export function seedBills(owner: E2eOwner, bills: E2eBill[]): string[] {
  const web = path.join(process.cwd(), "apps/web");
  const tsx = createRequire(path.join(web, "package.json")).resolve("tsx/cli");
  const out = execFileSync(
    process.execPath,
    [tsx, "--conditions=react-server", "scripts/e2e-bills.ts"],
    {
      cwd: web,
      input: JSON.stringify({ owner, bills }),
      env: { ...process.env, DATABASE_URL: databaseUrl() },
      encoding: "utf8",
    },
  );
  const last = out.trim().split("\n").at(-1) ?? "";
  return JSON.parse(last) as string[];
}

type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<unknown>;

/** Removes purchases with their lines and payments; attachments and flags go with them. */
export async function deleteBills(sql: Sql, ids: string[]): Promise<void> {
  for (const id of ids) {
    // A spec may have paid it on screen.
    await sql`
      with gone as (
        delete from payment_allocation where document_id = ${id}
        returning payment_id
      )
      delete from payment where id in (select payment_id from gone)`;
    await sql`delete from document_line_tax where document_id = ${id}`;
    await sql`delete from document_line where document_id = ${id}`;
    await sql`delete from document_attachment where document_id = ${id}`;
    await sql`update inbox_item set document_id = null, status = 1 where document_id = ${id}`;
    await sql`delete from document where id = ${id}`;
  }
}
