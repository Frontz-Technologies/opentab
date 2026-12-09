// Pure checks for scripts/pr-evidence.mjs. Nothing here reads a file or calls
// GitHub, so it is unit tested in apps/web/__tests__/pr-evidence.test.ts.

// Removes HTML comments and fenced code blocks. Fences are matched line by line.
function stripHidden(body) {
  const lines = body.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const kept = [];
  let fence = null;
  for (const line of lines) {
    const marker = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length
      ) {
        fence = null;
      }
    } else if (marker) {
      fence = marker[1];
    } else {
      kept.push(line);
    }
  }
  return kept;
}

function splitRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

const SEPARATOR = /^\|?[\s:|-]+\|?$/;

/**
 * Evidence rows of a description: one entry per table row, from every table
 * whose first header cell is "AC". A first cell may name several criteria
 * ("4, 6", "AC-4 & AC-6", "6 (#509)"). A row counts only when its Check cell
 * is not empty, so the untouched template row does not.
 * Returns { tables, covered: Set<number>, lines: Set<number> } where `lines`
 * are the indexes (into stripHidden's result) that belong to such tables.
 */
export function parseEvidenceRows(body) {
  const lines = stripHidden(body ?? "");
  const covered = new Set();
  const tableLines = new Set();
  let tables = 0;
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trimStart().startsWith("|")) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end].trimStart().startsWith("|"))
      end += 1;
    const header = splitRow(lines[i]).map((cell) => cell.toLowerCase());
    const hasSeparator = i + 1 < end && SEPARATOR.test(lines[i + 1].trim());
    if (hasSeparator && header[0] === "ac") {
      tables += 1;
      const checkIdx =
        header.indexOf("check") === -1 ? 1 : header.indexOf("check");
      for (let n = i; n < end; n += 1) tableLines.add(n);
      for (let n = i + 2; n < end; n += 1) {
        const cells = splitRow(lines[n]);
        if (!cells[checkIdx]) continue;
        const first = (cells[0] ?? "").replace(/\([^)]*\)/g, "");
        for (const num of first.match(/\d+/g) ?? []) covered.add(Number(num));
      }
    }
    i = end;
  }
  return { tables, covered, lines: tableLines, text: lines };
}

function relativeImages(text) {
  const urls = [];
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]*)/g))
    urls.push(m[1]);
  for (const tag of text.matchAll(/<img\s[^>]*>/gi)) {
    const src = /\ssrc\s*=\s*["']?([^"'\s>]*)/i.exec(tag[0]);
    if (src) urls.push(src[1]);
  }
  return urls.filter((url) => !/^https?:\/\//i.test(url));
}

/**
 * Problems that keep a pull request from being ready: [] means fine.
 * `body` may be null or undefined (an empty description).
 */
export function checkPrEvidence({ body, base, defaultBranch }) {
  const problems = [];
  if (base !== defaultBranch) {
    problems.push(`The base branch is "${base}", not "${defaultBranch}".`);
  }
  const { tables, covered, lines, text } = parseEvidenceRows(body);
  if (tables === 0 || covered.size === 0) {
    problems.push(
      "The description has no evidence table with a filled row. Use the columns AC | Check | Result | Evidence, one row per criterion.",
    );
  }
  const prose = text.filter((_, n) => !lines.has(n)).join("\n");
  const named = new Set(
    [...prose.matchAll(/\bAC-(\d+)\b/g)].map((m) => Number(m[1])),
  );
  for (const n of [...named].sort((a, b) => a - b)) {
    if (!covered.has(n))
      problems.push(
        `AC-${n} is named in the description but has no evidence row.`,
      );
  }
  for (const url of relativeImages(text.join("\n"))) {
    problems.push(
      `The image "${url}" is a relative path and will not load on GitHub. Attach it or use an https link.`,
    );
  }
  return problems;
}
