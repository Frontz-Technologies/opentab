// Prints the worst offenders of the report-only quality checks as markdown.
//   eslint -c eslint.quality.config.mjs . -f json | node scripts/quality-summary.mjs eslint
//   node scripts/quality-summary.mjs jscpd
// Capped at TOP_N rows, worst first. Used by the pr-check workflow.
import { readFileSync } from "node:fs";

const TOP_N = 20;
const [mode] = process.argv.slice(2);
const slash = (p) => p.replace(/\\/g, "/");

function eslintReport() {
  const files = JSON.parse(readFileSync(0, "utf8"));
  const byRule = new Map();
  for (const file of files) {
    const path = slash(file.filePath).replace(/.*\/apps\//, "apps/");
    for (const m of file.messages) {
      // The first number in each message is the measured value
      // ("has a complexity of 55", "has too many lines (598)", "depth of 5").
      const size = Number(m.message.match(/\d+/)?.[0] ?? 0);
      if (!byRule.has(m.ruleId)) byRule.set(m.ruleId, []);
      byRule.get(m.ruleId).push({ size, text: `${size} | ${path}:${m.line}` });
    }
  }
  const perRule = Math.ceil(TOP_N / Math.max(byRule.size, 1));
  const lines = [];
  let total = 0;
  for (const [rule, rows] of [...byRule].sort()) {
    rows.sort((a, b) => b.size - a.size);
    total += rows.length;
    lines.push(`${rule} (${rows.length} findings)`);
    for (const r of rows.slice(0, perRule)) lines.push(`  ${r.text}`);
  }
  return { title: `Complexity and size: ${total} findings`, lines };
}

function jscpdReport() {
  const { duplicates, statistics } = JSON.parse(
    readFileSync("work-tmp/jscpd/jscpd-report.json", "utf8"),
  );
  const { clones, percentage } = statistics.total;
  const lines = duplicates
    .sort((a, b) => b.lines - a.lines)
    .slice(0, TOP_N)
    .map(
      (d) =>
        `${d.lines} lines | ${slash(d.firstFile.name)}:${d.firstFile.start} = ${slash(d.secondFile.name)}:${d.secondFile.start}`,
    );
  return {
    title: `Duplicated code: ${clones} clones, ${percentage.toFixed(1)}% of lines`,
    lines,
  };
}

const { title, lines } = mode === "jscpd" ? jscpdReport() : eslintReport();
console.log(`### ${title}\n\n\`\`\`\n${lines.join("\n")}\n\`\`\``);
