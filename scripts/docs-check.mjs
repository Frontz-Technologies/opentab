#!/usr/bin/env node
// Checks that scripts, env variables and routes named in the docs exist. Usage:
// node scripts/docs-check.mjs (exit 1 on a miss).

import { checkDocs } from "./docs-check-lib.mjs";

const rows = checkDocs(process.cwd());

console.log("| Doc | Name | Kind | Found |\n| --- | --- | --- | --- |");
for (const r of rows)
  console.log(
    `| ${r.doc} | \`${r.name}\` | ${r.kind} | ${r.found ? "yes" : "NO"} |`,
  );

const missing = rows.filter((r) => !r.found);
if (missing.length > 0) {
  console.error(`\n${missing.length} name(s) in the docs are not in the code.`);
  process.exit(1);
}
console.log(`\n${rows.length} names checked, none missing.`);
