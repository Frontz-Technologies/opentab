/**
 * Books the bills of an e2e seed. `e2e/bills.ts` runs it with DATABASE_URL set
 * and `{ owner, bills }` as JSON on stdin; it prints the ids as one JSON line.
 */
import { readFileSync } from "node:fs";
import { createDb } from "@opentab/db";
import { seedBills } from "./e2e-bills/write";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("[e2e seed] DATABASE_URL is not set");
  const { owner, bills } = JSON.parse(readFileSync(0, "utf8"));
  const db = createDb(url, { max: 1 });
  console.log(JSON.stringify(await seedBills(db, owner, bills)));
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
