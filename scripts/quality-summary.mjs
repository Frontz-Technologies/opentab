// Prints the worst offenders of the report-only quality checks as markdown.
//   eslint -c eslint.quality.config.mjs . -f json | node scripts/quality-summary.mjs eslint
//   node scripts/quality-summary.mjs jscpd
// Capped at PER_RULE rows per ESLint rule and TOP_N clones, worst first. Used by the pr-check workflow.
import { readFileSync } from "node:fs";

const TOP_N = 20;
const [mode] = process.argv.slice(2);
const PER_RULE = 5;
// Repo-relative path with forward slashes, whatever the OS and checkout dir.
const repoPath = (p) =>
  p.replace(/\\/g, "/").replace(/^.*\/(apps|packages)\//, "$1/");

function readJson(source, label) {
  try {
    return JSON.parse(readFileSync(source, "utf8"));
  } catch (err) {
    console.error(`quality-summary: cannot read ${label}: ${err.message}`);
    process.exit(1);
  }
}

// "has a complexity of 55", "depth (5)", "too many lines (598)": take the
// measured value, not the first number (a name like `step2` has one too).
function measured(message) {
  const m =
    message.match(/complexity of (\d+)/) ??
    message.match(/\((\d+)\)/) ??
    message.match(/\d+/);
  return Number(m?.[1] ?? m?.[0] ?? 0);
}

function eslintReport() {
  const files = readJson(0, "the ESLint JSON report on stdin");
  const byRule = new Map();
  for (const file of files) {
    const path = repoPath(file.filePath);
    for (const m of file.messages) {
      const rule = m.ruleId ?? "parse error";
      const size = measured(m.message);
      if (!byRule.has(rule)) byRule.set(rule, []);
      byRule.get(rule).push({ size, text: `${size} | ${path}:${m.line}` });
    }
  }
  const lines = [];
  let total = 0;
  for (const [rule, rows] of [...byRule].sort()) {
    rows.sort((a, b) => b.size - a.size);
    total += rows.length;
    lines.push(`${rule} (${rows.length} findings)`);
    for (const r of rows.slice(0, PER_RULE)) lines.push(`  ${r.text}`);
  }
  return { title: `Complexity and size: ${total} findings`, lines };
}

function jscpdReport() {
  const { duplicates, statistics } = readJson(
    "work-tmp/jscpd/jscpd-report.json",
    "work-tmp/jscpd/jscpd-report.json",
  );
  const { clones, percentage } = statistics.total;
  const lines = duplicates
    .sort((a, b) => b.lines - a.lines)
    .slice(0, TOP_N)
    .map(
      (d) =>
        `${d.lines} lines | ${repoPath(d.firstFile.name)}:${d.firstFile.start} = ${repoPath(d.secondFile.name)}:${d.secondFile.start}`,
    );
  return {
    title: `Duplicated code: ${clones} clones, ${percentage.toFixed(1)}% of lines`,
    lines,
  };
}

const { title, lines } = mode === "jscpd" ? jscpdReport() : eslintReport();
console.log(`### ${title}\n\n\`\`\`\n${lines.join("\n")}\n\`\`\``);
