// Flaky test report: lists tests that passed only on retry in Playwright's
// JSON reporter output and prints a markdown summary. Report-only: the CLI
// never exits non-zero. Usage: node scripts/flaky-report.mjs <report.json>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function findFlakyTests(report) {
  const results = [];
  function walk(suites, titles) {
    for (const suite of suites ?? []) {
      const path = suite.title ? [...titles, suite.title] : titles;
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          if (test.status === "flaky") {
            results.push(
              [...path, spec.title].join(" > ") + ` [${test.projectName}]`,
            );
          }
        }
      }
      walk(suite.suites, path);
    }
  }
  walk(report.suites, []);
  return results;
}

export function formatSummary(titles) {
  let out = `## Flaky tests: ${titles.length}\n\n`;
  for (const title of titles) out += `- ${title}\n`;
  return out;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
    process.stdout.write(formatSummary(findFlakyTests(report)));
  } catch (err) {
    process.stdout.write(`Flaky report skipped: ${err.message}\n`);
  }
}
