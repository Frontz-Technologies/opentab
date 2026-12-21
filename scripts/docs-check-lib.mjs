// Pure helpers behind scripts/docs-check.mjs: no fs, no child_process.

// Names that are pnpm built-ins or tools run through pnpm, not package scripts.
const SKIP_SCRIPTS = new Set([
  "install",
  "i",
  "add",
  "exec",
  "dlx",
  "why",
  "outdated",
  "update",
  "store",
  "env",
  "approve-builds",
  "run",
  "vitest",
  "tsc",
  "eslint",
  "playwright",
  "drizzle-kit",
  "prettier",
  "next",
  "tsx",
  "knip",
  "turbo",
]);

// Absolute paths that name places on disk or in a container, not app routes.
const BLOCKED_ROUTE_PREFIXES = [
  "/app/",
  "/home/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/usr/",
  "/opt/",
  "/dev/",
  "/proc/",
  "/bin/",
  "/root/",
  "/data/",
  "/src/",
  "/public/",
];

const ROUTE_FILES = new Set(["page.tsx", "route.ts", "route.js", "page.js"]);

const ENV_TOKEN = "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+";
const ENV_LINE_RE = new RegExp(`^\\s*(?:export\\s+)?(${ENV_TOKEN})\\s*=`);
const ENV_SPAN_RE = new RegExp(`^(${ENV_TOKEN})(?:=[\\s\\S]*)?$`);

/** Splits markdown into inline backtick spans and fenced-block lines. */
function splitSpans(markdown) {
  const inline = [];
  const fenced = [];
  let fence = null;
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence.char &&
        marker[1].length >= fence.len
      )
        fence = null;
      else fenced.push(line);
      continue;
    }
    if (marker) {
      fence = { char: marker[1][0], len: marker[1].length };
      continue;
    }
    for (const m of line.matchAll(/`([^`\n]+)`/g)) inline.push(m[1]);
  }
  return { inline, fenced };
}

function isUsableScript(name) {
  if (!name || !/^[a-z][\w:.-]*$/.test(name)) return false;
  return !SKIP_SCRIPTS.has(name);
}

function scanCommands(text, seen, out) {
  for (const m of text.matchAll(/\bpnpm\b/g)) {
    const tokens = text
      .slice(m.index + 4)
      .split(/\s+/)
      .map((t) => t.replace(/[`;,)]+$/, ""))
      .filter(Boolean);
    let script = null;
    let i = 0;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t === "--filter") {
        i += 2;
        continue;
      }
      if (t.startsWith("-")) {
        i += 1;
        continue;
      }
      script = t;
      i += 1;
      break;
    }
    if (script === "run") script = tokens[i] ?? null;
    if (!isUsableScript(script) || seen.has(script)) continue;
    seen.add(script);
    out.push(script);
  }
}

function normalizeRoute(span) {
  if (!/^\/[a-z]/.test(span)) return null;
  if (/[\s<>*{}$]/.test(span) || span.includes("...")) return null;
  let path = span.split("?")[0].split("#")[0];
  while (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (BLOCKED_ROUTE_PREFIXES.some((p) => path.startsWith(p))) return null;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0 || segments[segments.length - 1].includes("."))
    return null;
  return path;
}

/** Route segments of a page or route file; `(group)` folders are dropped. */
function fileSegments(file) {
  const p = String(file ?? "").replace(/\\/g, "/");
  const prefix = "apps/web/app/";
  if (!p.startsWith(prefix)) return null;
  const parts = p.slice(prefix.length).split("/").filter(Boolean);
  if (parts.length === 0 || !ROUTE_FILES.has(parts[parts.length - 1]))
    return null;
  return parts.slice(0, -1).filter((s) => !/^\(.*\)$/.test(s));
}

// True when the doc route is a prefix of the file's route.
function segMatches(fileSegs, routeSegs, fi, ri) {
  if (ri === routeSegs.length) return true;
  if (fi === fileSegs.length) return false;
  const seg = fileSegs[fi];
  if (/^\[\[?\.\.\..+\]\]?$/.test(seg)) {
    for (let take = 1; take <= routeSegs.length - ri; take += 1) {
      if (segMatches(fileSegs, routeSegs, fi + 1, ri + take)) return true;
    }
    return false;
  }
  if (/^\[.+\]$/.test(seg))
    return segMatches(fileSegs, routeSegs, fi + 1, ri + 1);
  return (
    seg === routeSegs[ri] && segMatches(fileSegs, routeSegs, fi + 1, ri + 1)
  );
}

/** Pnpm script names, env var names and routes a markdown file mentions. */
export function extractNames(markdown) {
  const { inline, fenced } = splitSpans(markdown);
  const commands = [];
  const envVars = new Set();
  const routes = new Set();
  const seenCmd = new Set();
  for (const span of inline) {
    scanCommands(span, seenCmd, commands);
    const env = ENV_SPAN_RE.exec(span);
    if (env) envVars.add(env[1]);
    const route = normalizeRoute(span);
    if (route) routes.add(route);
  }
  for (const line of fenced) {
    scanCommands(line, seenCmd, commands);
    const env = ENV_LINE_RE.exec(line);
    if (env) envVars.add(env[1]);
  }
  return { commands, envVars: [...envVars], routes: [...routes] };
}

/** True if a documented route is, or is a prefix of, a page or route handler. */
export function routeMatches(route, routeFiles) {
  const normalized = normalizeRoute(String(route ?? ""));
  if (!normalized) return false;
  const routeSegs = normalized.split("/").filter(Boolean);
  return routeFiles.some((file) => {
    const segs = fileSegments(file);
    return segs !== null && segMatches(segs, routeSegs, 0, 0);
  });
}
