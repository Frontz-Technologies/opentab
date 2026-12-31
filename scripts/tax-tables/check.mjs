// Tax table review: reads the tax table JSON files of every country package
// and reports tables that have no entry for this or next year, end this year,
// carry over to next year through an open-ended entry (from October on), run
// this year on an open entry not reviewed this year, or were not reviewed
// for longer than the limit. Read-only: it changes nothing and calls no
// website. Usage: node scripts/tax-tables/check.mjs [YYYY-MM-DD]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const covers = (e, year) =>
  e.fromYear <= year && (e.toYear === null || year <= e.toYear);

function addMonths(isoDate, months) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export function reviewTaxTables(tables, today, maxAgeMonths = 12) {
  const thisYear = Number(today.slice(0, 4));
  const nextYear = thisYear + 1;
  const oldestOk = addMonths(today, -maxAgeMonths);
  const findings = [];
  for (const { id: table, entries } of tables) {
    for (const year of [thisYear, nextYear]) {
      if (entries.some((e) => covers(e, year))) continue;
      const ends =
        year === nextYear && entries.some((e) => e.toYear === thisYear);
      findings.push({ table, kind: ends ? "ends" : "missing", year });
    }
    const next = entries.find((e) => covers(e, nextYear));
    // From October on: before that nobody can know the next year's law, and the issue would never close.
    const autumn = today.slice(5, 7) >= "10";
    if (autumn && next?.toYear === null && next.fromYear < nextYear) {
      findings.push({ table, kind: "open-ended", year: nextYear });
    }
    if (
      entries.some(
        (e) =>
          e.toYear === null &&
          e.fromYear < thisYear &&
          e.reviewedOn < `${thisYear}-01-01`,
      )
    ) {
      findings.push({ table, kind: "unchecked", year: thisYear });
    }
    if (
      entries.some(
        (e) =>
          (e.toYear === null || e.toYear >= thisYear) &&
          e.reviewedOn < oldestOk,
      )
    ) {
      findings.push({ table, kind: "stale" });
    }
  }
  return findings;
}

const TEXT = {
  missing: (f) => `no entry for ${f.year}`,
  ends: (f) => `the last entry ends this year, no entry for ${f.year}`,
  "open-ended": (f) =>
    `${f.year} uses the open-ended entry, no entry of its own`,
  unchecked: (f) =>
    `${f.year} runs on an open entry not reviewed since the year began`,
  stale: () => "an entry in use was not reviewed for over 12 months",
};

export function formatReport(findings, today) {
  if (findings.length === 0) {
    return `No tax table needs review (checked ${today}).\n`;
  }
  const lines = findings.map((f) => `- ${f.table}: ${TEXT[f.kind](f)}`);
  return `Tax tables to review (checked ${today}):\n\n${lines.join("\n")}\n`;
}

export function loadTables(packagesDir) {
  const tables = [];
  for (const pkg of readdirSync(packagesDir)) {
    if (!pkg.startsWith("country-")) continue;
    const dir = join(packagesDir, pkg, "src", "tax-tables");
    let files = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const f of files) {
      tables.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    }
  }
  // A moved folder must not read as "all is fine".
  if (tables.length === 0)
    throw new Error(`No tax tables found in ${packagesDir}`);
  return tables;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const today = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  const findings = reviewTaxTables(loadTables("packages"), today);
  process.stdout.write(formatReport(findings, today));
}
