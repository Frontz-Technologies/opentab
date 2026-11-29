// Pure helpers for scripts/qa.mjs. Nothing here starts a process or opens a
// connection, so apps/web/__tests__/qa-lib.test.ts can run them directly.

import { existsSync, readFileSync } from "node:fs";

export const DB_PREFIX = "opentab_qa_";

// Throws on a malformed --flag; qa.mjs turns that into a one-line error.
export function parseArgs(argv) {
  const opts = { flags: {} };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--prod") opts.prod = true;
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--url") opts.url = argv[++i];
    else if (a === "--flag") {
      const kv = argv[++i] ?? "";
      const eq = kv.indexOf("=");
      if (eq < 1) throw new Error(`--flag expects KEY=VALUE, got "${kv}"`);
      opts.flags[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (a === "--no-worker") opts.noWorker = true;
    else if (a === "--name") opts.name = argv[++i];
    else if (a === "--id") opts.id = argv[++i];
    else if (a === "--all") opts.all = true;
    else if (a === "--errors") opts.errors = true;
    else if (a === "--lines") opts.lines = Number(argv[++i]);
    else if (a === "--keep-db") opts.keepDb = true;
    else rest.push(a);
  }
  return { opts, rest };
}

export function readEnvLocal(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 0) continue;
    let v = t.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    out[t.slice(0, eq).trim()] = v;
  }
  return out;
}

export function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

export function redact(url) {
  const u = new URL(url);
  if (u.password) u.password = "***";
  return u.toString();
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Session id and database name for a new session. The database name is
// lowercase and always starts with DB_PREFIX: dropDb refuses anything else.
export function buildSessionIds(name, now = new Date()) {
  const id = `${(name ?? "qa").replace(/[^a-zA-Z0-9-]/g, "-")}-${stamp(now)}`;
  const db = `${DB_PREFIX}${id.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase()}`;
  return { id, db };
}

export function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function isRunning(state) {
  return !state.stoppedAt && Object.values(state.pids ?? {}).some(alive);
}
