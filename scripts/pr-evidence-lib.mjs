// Pure checks for scripts/pr-evidence.mjs. Nothing here reads a file or calls
// GitHub, so it is unit tested in apps/web/__tests__/pr-evidence.test.ts.

// Removes HTML comments and fenced code blocks. Fences are matched line by line.
function stripHidden(body) {
  const lines = body.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/);
  const kept = [];
  let fence = null;
  for (const line of lines) {
    const marker = /^ {0,3}(```+|~~~+)(.*)$/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[2].trim() === "" &&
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

// "4", "AC-4", "4, 6", "AC-4 & AC-6": nothing else names criteria, so a row
// such as "Round-1 fix" or "E2E" is not one.
const CRITERION = /^(?:AC-)?\d+$/i;
const CRITERIA_SEPARATOR = /\s*(?:,|&|\/|\band\b)\s*/i;

function namesCriteria(cell) {
  return cell.split(CRITERIA_SEPARATOR).every((part) => CRITERION.test(part));
}

const TABLE_LINE = /^ {0,3}\|/;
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
  const empty = new Set();
  let tables = 0;
  let i = 0;
  while (i < lines.length) {
    if (!TABLE_LINE.test(lines[i])) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < lines.length && TABLE_LINE.test(lines[end])) end += 1;
    const header = splitRow(lines[i]).map((cell) => cell.toLowerCase());
    const hasSeparator = i + 1 < end && SEPARATOR.test(lines[i + 1].trim());
    if (hasSeparator && header[0] === "ac") {
      tables += 1;
      const checkIdx =
        header.indexOf("check") === -1 ? 1 : header.indexOf("check");
      for (let n = i; n < end; n += 1) tableLines.add(n);
      for (let n = i + 2; n < end; n += 1) {
        const cells = splitRow(lines[n]);
        const first = (cells[0] ?? "").replace(/\([^)]*\)/g, "").trim();
        if (!namesCriteria(first)) continue;
        const numbers = (first.match(/\d+/g) ?? []).map(Number);
        for (const num of numbers) (cells[checkIdx] ? covered : empty).add(num);
      }
    }
    i = end;
  }
  return { tables, covered, empty, lines: tableLines, text: lines };
}

function imageUrls(text) {
  const urls = [];
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]*)/g))
    urls.push(m[1]);
  for (const tag of text.matchAll(/<img\s[^>]*>/gi)) {
    const src = /\ssrc\s*=\s*["']?([^"'\s>]*)/i.exec(tag[0]);
    if (src) urls.push(src[1]);
  }
  return urls;
}

function relativeImages(source) {
  // Inline code shows its text, so an image written in it is not an image.
  const text = source.replace(/`[^`\n]*`/g, "");
  return imageUrls(text).filter((url) => !/^https?:\/\//i.test(url));
}

// "Evidence: none (docs only)" is the one way to skip the table. Returns "ok"
// when a line gives a reason, "no reason" when a line has none or empty
// brackets or only the template word "reason", null otherwise. A line such as
// "Evidence: none of the screens changed" is prose. Indented code is not a line
// of the description. A list marker, backticks or bold around the line are
// ignored, so the template line can be copied as it is.
function findOptOut(lines) {
  let result = null;
  for (const line of lines) {
    if (/^ {4}|^\t/.test(line)) continue;
    // A marker followed by five spaces starts a code block inside the item.
    if (/^\s*(?:[-*+]|\d+[.)]) {5}/.test(line)) continue;
    let rest = line
      .trim()
      .toLowerCase()
      .replace(/^(?:[-*+]|\d+[.)]) {1,4}/, "")
      .replace(/^(\*\*|__)evidence:\1/, "evidence:");
    // Unwrap one matching pair around the whole line, never stray characters.
    const wrapped = /^(`{1,3}|\*\*?|__?)(.+)\1$/.exec(rest);
    if (wrapped && !wrapped[2].includes(wrapped[1])) rest = wrapped[2].trim();
    if (!rest.startsWith("evidence:")) continue;
    const value = rest.slice("evidence:".length).trim();
    if (!value.startsWith("none")) continue;
    const reason = value.slice("none".length).trim();
    if (reason === "") result ??= "no reason";
    else if (reason.startsWith("(") && reason.endsWith(")")) {
      const text = reason.slice(1, -1).trim();
      if (text && text !== "reason" && text !== "<reason>") return "ok";
      result ??= "no reason";
    }
  }
  return result;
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
  const { tables, covered, empty, lines, text } = parseEvidenceRows(body);
  const optOut = findOptOut(text);
  const noTable = tables === 0 || covered.size === 0;
  if (noTable && optOut !== "ok") {
    if (optOut === "no reason") {
      problems.push(
        "The line Evidence: none needs a reason in brackets, for example Evidence: none (docs only).",
      );
    }
    problems.push(
      "The description has no evidence table with a filled row. Use the columns AC | Check | Result | Evidence, one row per criterion.",
    );
  }
  if (covered.size > 0 || optOut === "ok") {
    for (const n of [...empty].sort((a, b) => a - b)) {
      if (!covered.has(n))
        problems.push(`The row for AC-${n} has an empty Check cell.`);
    }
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

const REPLACED_LINE = /^ {0,3}(?:[-*+] +)?pictures replaced:(.*)$/i;
const UPLOADS = "https://github.com/user-attachments/assets/";

// Every picture a text shows: images, and uploads (a video is a bare link).
function pictureLinks(source) {
  const text = stripHidden(source)
    .join("\n")
    .replace(/`[^`\n]*`/g, "");
  const urls = imageUrls(text).filter((url) => /^https?:\/\//i.test(url));
  const uploads = (text.match(/https:\/\/[^\s"'<>()\]]+/g) ?? [])
    .map((url) => url.replace(/[.,;:!?*_]+$/, ""))
    .filter((url) => url.startsWith(UPLOADS));
  return [...urls, ...uploads];
}

/**
 * Problems when a picture of an earlier version of the description is now
 * neither in the description nor in a comment. `earlier` and `comments` are
 * lists of texts. A line "Pictures replaced: <why>" in the description passes.
 */
export function checkLostPictures({ body, earlier, comments }) {
  const reasons = stripHidden(body ?? "").flatMap(
    (line) => REPLACED_LINE.exec(line)?.[1].trim() ?? [],
  );
  if (reasons.some((reason) => reason && !reason.startsWith("<"))) return [];
  const live = [body ?? "", ...comments].map((t) => stripHidden(t).join("\n"));
  const lost = [...new Set(earlier.flatMap(pictureLinks))].filter(
    (url) => !live.some((text) => text.includes(url)),
  );
  if (lost.length === 0) return [];
  return [
    `Pictures of an earlier version of the description are gone from it and from the comments:\n${lost.map((url) => `  ${url}`).join("\n")}\nPut them back, or say why in a line of the description: Pictures replaced: <why>\nMoved to a comment? Re-run this check.`,
  ];
}
