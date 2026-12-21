// Checks behind scripts/docs-check.mjs and the docs-references test: which
// docs to read, what names they mention, and whether the code has them.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
// In a fenced block a variable is set (`VAR=`, `-e VAR=`, `export VAR=`,
// `# VAR=`) or is a YAML key (`VAR: x`). `$VAR` and `${VAR}` are reads of a
// shell variable, not settings.
const ENV_LINE_RE = new RegExp(
  `(?:^|[\\s"'#;(])(${ENV_TOKEN})(?==|:\\s|:$)`,
  "g",
);
const ENV_PROCESS_RE = new RegExp(`process\\.env\\.(${ENV_TOKEN})`, "g");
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
    let filter = null;
    let i = 0;
    while (i < tokens.length) {
      const t = tokens[i];
      if (t === "--filter" || t === "-F") {
        filter = tokens[i + 1] ?? null;
        i += 2;
        continue;
      }
      if (t.startsWith("--filter=")) filter = t.slice(9);
      if (t.startsWith("-")) {
        i += 1;
        continue;
      }
      script = t;
      i += 1;
      break;
    }
    if (script === "run") script = tokens[i] ?? null;
    if (!isUsableScript(script)) continue;
    const key = `${filter ?? ""}\u0000${script}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ script, filter });
  }
}

// URLs name routes as host:port/path. Only the path is kept.
function urlRoutes(text) {
  const out = [];
  for (const m of text.matchAll(
    /(?<!@)(?:https?:\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?(\/[a-z][^\s"'`)<>]*)/g,
  ))
    out.push(m[1]);
  return out;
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

// Endpoints of the Better Auth handler at apps/web/app/api/auth/[...all] that
// the docs name. A catch-all folder matches any path, so these are listed by
// hand, checked against the Better Auth docs, not derived from the code.
const KNOWN_CATCH_ALL_ROUTES = new Set([
  "/api/auth/get-session",
  "/api/auth/list-sessions",
  "/api/auth/sign-out",
]);

// True when the doc route is a prefix of the file's route.
function segMatches(fileSegs, routeSegs, fi, ri, catchAll) {
  if (ri === routeSegs.length) return true;
  if (fi === fileSegs.length) return false;
  const seg = fileSegs[fi];
  if (/^\[\[?\.\.\..+\]\]?$/.test(seg)) {
    if (!catchAll) return false;
    for (let take = 1; take <= routeSegs.length - ri; take += 1) {
      if (segMatches(fileSegs, routeSegs, fi + 1, ri + take, catchAll))
        return true;
    }
    return false;
  }
  if (/^\[.+\]$/.test(seg))
    return segMatches(fileSegs, routeSegs, fi + 1, ri + 1, catchAll);
  return (
    seg === routeSegs[ri] &&
    segMatches(fileSegs, routeSegs, fi + 1, ri + 1, catchAll)
  );
}

/**
 * Pnpm scripts, env var names and routes a markdown file mentions. `envVars`
 * are variables the doc sets or reads (`VAR=`, `-e VAR=`, YAML key,
 * `process.env.VAR`); `envNames` are bare `NAME` spans, which may be any
 * constant.
 */
export function extractNames(markdown) {
  const { inline, fenced } = splitSpans(markdown);
  const commands = [];
  const envVars = new Set();
  const envNames = new Set();
  const routes = new Set();
  const seenCmd = new Set();
  const addRoute = (span) => {
    const route = normalizeRoute(span);
    if (route) routes.add(route);
  };
  for (const span of inline) {
    scanCommands(span, seenCmd, commands);
    const env = ENV_SPAN_RE.exec(span);
    if (env && span.includes("=")) envVars.add(env[1]);
    else if (env) envNames.add(env[1]);
    for (const m of span.matchAll(ENV_PROCESS_RE)) envVars.add(m[1]);
    addRoute(span);
    urlRoutes(span).forEach(addRoute);
  }
  for (const line of fenced) {
    scanCommands(line, seenCmd, commands);
    for (const m of line.matchAll(ENV_LINE_RE)) envVars.add(m[1]);
    for (const m of line.matchAll(ENV_PROCESS_RE)) envVars.add(m[1]);
    urlRoutes(line).forEach(addRoute);
  }
  return {
    commands,
    envVars: [...envVars],
    envNames: [...envNames],
    routes: [...routes],
  };
}

/** True if a documented route is, or is a prefix of, a page or route handler. */
export function routeMatches(route, routeFiles) {
  const normalized = normalizeRoute(String(route ?? ""));
  if (!normalized) return false;
  const routeSegs = normalized.split("/").filter(Boolean);
  return routeFiles.some((file) => {
    const segs = fileSegments(file);
    return (
      segs !== null &&
      segMatches(segs, routeSegs, 0, 0, KNOWN_CATCH_ALL_ROUTES.has(normalized))
    );
  });
}

const git = (root, ...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\n")
    .filter(Boolean);

/** Nested AGENTS.md files tracked by git; worktree copies are skipped. */
export function folderGuides(root) {
  return git(root, "ls-files", "*AGENTS.md").filter(
    (f) =>
      f.includes("/") &&
      f.endsWith("/AGENTS.md") &&
      !f.startsWith(".claude/worktrees/"),
  );
}

/** Every doc to check: root guides, docs/, skills and the folder AGENTS.md files. */
export function docFiles(root) {
  const tracked = git(root, "ls-files", "*.md");
  const folders = new Set(folderGuides(root));
  return tracked.filter(
    (f) =>
      ["AGENTS.md", "CONTRIBUTING.md", "README.md"].includes(f) ||
      /^docs\/[^/]+\.md$/.test(f) ||
      /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(f) ||
      folders.has(f),
  );
}

// Env vars count only when code, an example env file, turbo.json or a compose
// file mentions them: not tests, not other docs.
const ENV_SOURCES = [
  "apps",
  "packages",
  "e2e",
  ".github",
  "turbo.json",
  "docker-compose.yml",
  "docker/*.yml",
  "*.example",
  "*.sample",
  ":!*.md",
  ":!**/__tests__/**",
  ":!**/*.test.*",
  ":!**/*.spec.*",
  ":!pnpm-lock.yaml",
];

function loadFacts(root) {
  const packages = new Map();
  const union = new Set();
  for (const file of git(root, "ls-files", "package.json", "**/package.json")) {
    const pkg = JSON.parse(readFileSync(join(root, file), "utf8"));
    const names = new Set(Object.keys(pkg.scripts ?? {}));
    packages.set(pkg.name ?? file, names);
    names.forEach((n) => union.add(n));
  }
  const envTokens = new Set(
    git(
      root,
      "grep",
      "-ohIE",
      "\\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\\b",
      "--",
      ...ENV_SOURCES,
    ),
  );
  // A bare `NAME` may be a constant in code or in a test, so tests count.
  const anyTokens = new Set(
    git(
      root,
      "grep",
      "-ohIE",
      "\\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\\b",
      "--",
      ".",
      ":!*.md",
      ":!pnpm-lock.yaml",
    ),
  );
  return {
    packages,
    union,
    envTokens,
    anyTokens,
    routeFiles: git(root, "ls-files", "apps/web/app"),
  };
}

// `--filter web` or `-F @opentab/web` names a package by its full name or by
// the part after the scope.
function scriptPool(facts, filter) {
  if (!filter) return facts.union;
  for (const [name, scripts] of facts.packages)
    if (name === filter || name.endsWith(`/${filter}`)) return scripts;
  return new Set();
}

/** One row per name the docs mention: { doc, name, kind, found }. */
export function checkDocs(root) {
  const facts = loadFacts(root);
  const rows = [];
  for (const doc of docFiles(root)) {
    const names = extractNames(readFileSync(join(root, doc), "utf8"));
    for (const { script, filter } of names.commands) {
      rows.push({
        doc,
        name: `pnpm ${filter ? `--filter ${filter} ` : ""}${script}`,
        kind: "command",
        found: scriptPool(facts, filter).has(script),
      });
    }
    for (const name of names.envVars)
      rows.push({ doc, name, kind: "env", found: facts.envTokens.has(name) });
    for (const name of names.envNames)
      rows.push({ doc, name, kind: "name", found: facts.anyTokens.has(name) });
    for (const name of names.routes)
      rows.push({
        doc,
        name,
        kind: "route",
        found: routeMatches(name, facts.routeFiles),
      });
  }
  return rows;
}
