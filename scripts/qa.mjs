#!/usr/bin/env node
// Isolated, throwaway QA sessions on the current checkout: a fresh database,
// a free port, its own env overrides and a log folder per session, so agents
// and developers can verify a change without clobbering each other or their
// own dev setup. See .claude/skills/debugging-opentab/SKILL.md.
//
// Usage: pnpm qa <start|status|logs|e2e|stop|clean|help> [options]

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const QA_DIR = join(ROOT, "work-tmp", "qa");
const LATEST_FILE = join(QA_DIR, "latest");
const ENV_LOCAL = join(ROOT, "apps", "web", ".env.local");
const IS_WIN = process.platform === "win32";
const DB_PREFIX = "opentab_qa_";

// `postgres` is a dependency of packages/db, not of the root. It ships as
// ESM, so require() returns the module namespace: take its default export.
const postgresModule = createRequire(
  new URL("../packages/db/package.json", import.meta.url),
)("postgres");
const postgres = postgresModule.default ?? postgresModule;

// ── helpers ────────────────────────────────────────────────────────────────

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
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
      if (eq < 1) die(`--flag expects KEY=VALUE, got "${kv}"`);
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

function readEnvLocal() {
  if (!existsSync(ENV_LOCAL)) return {};
  const out = {};
  for (const line of readFileSync(ENV_LOCAL, "utf8").split(/\r?\n/)) {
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

function sessionIds() {
  if (!existsSync(QA_DIR)) return [];
  return readdirSync(QA_DIR).filter((d) =>
    existsSync(join(QA_DIR, d, "state.json")),
  );
}

function readState(id) {
  const p = join(QA_DIR, id, "state.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

function writeState(state) {
  writeFileSync(
    join(QA_DIR, state.id, "state.json"),
    JSON.stringify(state, null, 2) + "\n",
  );
}

function resolveId(id) {
  const chosen =
    id ??
    (existsSync(LATEST_FILE) ? readFileSync(LATEST_FILE, "utf8").trim() : "");
  if (!chosen || !readState(chosen)) die("No QA session. Run `pnpm qa start`.");
  return chosen;
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isRunning(state) {
  return !state.stoppedAt && Object.values(state.pids ?? {}).some(alive);
}

function portFree(port) {
  return new Promise((res) => {
    const srv = createServer();
    srv.once("error", () => res(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => res(true)));
  });
}

// 3000 stays free for a developer's own `pnpm dev`.
async function findFreePort() {
  const taken = new Set(
    sessionIds()
      .map(readState)
      .filter((s) => s && isRunning(s))
      .map((s) => s.port),
  );
  for (let p = 3001; p < 3100; p++) {
    if (!taken.has(p) && (await portFree(p))) return p;
  }
  die("No free port between 3001 and 3099.");
}

function withDatabase(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

function redact(url) {
  const u = new URL(url);
  if (u.password) u.password = "***";
  return u.toString();
}

async function adminSql(baseUrl, query) {
  const sql = postgres(withDatabase(baseUrl, "postgres"), {
    max: 1,
    onnotice: () => {},
  });
  try {
    await sql.unsafe(query);
  } finally {
    await sql.end();
  }
}

async function dropDb(baseUrl, name) {
  // Never drop a database this script didn't create.
  if (!name?.startsWith(DB_PREFIX)) return;
  await adminSql(baseUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

// Run a command to completion, logging to a file. Resolves with the exit code.
function run(cmd, args, env, logFile) {
  const fd = openSync(logFile, "a");
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env,
    shell: IS_WIN,
    stdio: ["ignore", fd, fd],
  });
  return new Promise((res) => {
    child.on("close", (code) => res(code ?? 1));
    child.on("error", () => res(1));
  });
}

// Start a long-running process in its own process group so stop can kill
// the whole tree (pnpm -> next -> workers).
function launch(cmd, args, env, logFile) {
  const fd = openSync(logFile, "a");
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env,
    shell: IS_WIN,
    detached: true,
    stdio: ["ignore", fd, fd],
  });
  child.unref();
  return child.pid;
}

function tail(file, n, filter) {
  if (!existsSync(file)) return [];
  let lines = readFileSync(file, "utf8").split(/\r?\n/);
  if (filter) lines = lines.filter((l) => filter.test(l));
  return lines.slice(-n);
}

async function killTree(pid) {
  if (!alive(pid)) return;
  if (IS_WIN) {
    await run(
      "taskkill",
      ["/pid", String(pid), "/T", "/F"],
      process.env,
      "NUL",
    );
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    /* already gone */
  }
  for (let i = 0; i < 10 && alive(pid); i++) {
    await new Promise((r) => setTimeout(r, 500));
  }
  if (alive(pid)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ── commands ───────────────────────────────────────────────────────────────

async function start(opts) {
  const env = readEnvLocal();
  if (!env.DATABASE_URL) die("DATABASE_URL is missing in apps/web/.env.local.");
  if (!env.REDIS_URL) die("REDIS_URL is missing in apps/web/.env.local.");

  const id = `${(opts.name ?? "qa").replace(/[^a-zA-Z0-9-]/g, "-")}-${stamp()}`;
  const dir = join(QA_DIR, id);
  // Validate before creating anything, so a refused start leaves no state.
  if (opts.port && !(await portFree(opts.port))) {
    die(`Port ${opts.port} is in use.`);
  }
  const port = opts.port ?? (await findFreePort());
  mkdirSync(join(dir, "screenshots"), { recursive: true });
  // Pass --url when the browser reaches the app through a tunnel or another
  // host: auth checks the request origin against NEXT_PUBLIC_APP_URL.
  const url = opts.url ?? `http://localhost:${port}`;
  const db = `${DB_PREFIX}${id.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase()}`;
  const dbUrl = withDatabase(env.DATABASE_URL, db);

  const state = {
    id,
    mode: opts.prod ? "prod" : "dev",
    port,
    url,
    db,
    dbUrl: redact(dbUrl),
    flags: opts.flags,
    pids: {},
    startedAt: new Date().toISOString(),
    cwd: ROOT,
  };
  writeState(state);
  // Point `latest` here only once state.json exists. A file, not a symlink,
  // so it works on Windows.
  writeFileSync(LATEST_FILE, id + "\n");

  const fail = async (msg, log) => {
    console.error(msg);
    if (log) console.error(tail(log, 30).join("\n"));
    await stop({ id }, { quiet: true });
    process.exit(1);
  };

  console.log(`Creating database ${db}`);
  await adminSql(env.DATABASE_URL, `CREATE DATABASE "${db}"`);
  const pushLog = join(dir, "db-push.log");
  const childBase = { ...process.env, ...env, DATABASE_URL: dbUrl };
  const pushed = await run(
    "pnpm",
    ["--filter", "@opentab/db", "exec", "drizzle-kit", "push", "--force"],
    childBase,
    pushLog,
  );
  if (pushed !== 0) await fail(`Schema push failed. Log: ${pushLog}`, pushLog);

  // Real env wins over .env.local in both Next and the worker, so overrides
  // go through the child env. NEXT_PUBLIC_* must also be set for the build.
  const childEnv = {
    ...childBase,
    NEXT_PUBLIC_APP_URL: url,
    PORT: String(port),
    ...opts.flags,
  };
  const appLog = join(dir, "app.log");

  if (opts.prod) {
    console.log("Building (production)...");
    const buildLog = join(dir, "build.log");
    const built = await run(
      "pnpm",
      ["--filter", "@opentab/web", "exec", "next", "build"],
      childEnv,
      buildLog,
    );
    if (built !== 0) await fail(`Build failed. Log: ${buildLog}`, buildLog);
  }

  state.pids.app = launch(
    "pnpm",
    [
      "--filter",
      "@opentab/web",
      "exec",
      "next",
      opts.prod ? "start" : "dev",
      "-p",
      String(port),
    ],
    childEnv,
    appLog,
  );
  if (!opts.noWorker) {
    state.pids.worker = launch(
      "pnpm",
      ["--filter", "@opentab/web", "worker"],
      childEnv,
      join(dir, "worker.log"),
    );
  }
  writeState(state);

  // Health is checked on the local port, whatever --url says.
  const deadline = Date.now() + (opts.prod ? 600 : 180) * 1000;
  for (;;) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/healthz`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline)
      await fail("App did not become healthy.", appLog);
    await new Promise((r) => setTimeout(r, 2000));
  }

  console.log(`
QA session ready
  id:    ${id}
  url:   ${url}
  port:  ${port} (${state.mode})
  db:    ${db}
  logs:  ${dir}

Next: pnpm qa e2e <spec> | pnpm qa logs --errors | pnpm qa stop`);
}

function status() {
  const ids = sessionIds();
  if (!ids.length) return console.log("No QA sessions.");
  for (const id of ids) {
    const s = readState(id);
    const state = s.stoppedAt ? "stopped" : isRunning(s) ? "running" : "dead";
    const mins = Math.round((Date.now() - Date.parse(s.startedAt)) / 60000);
    console.log(`${id}  ${state.padEnd(7)}  ${s.mode}  ${s.url}  ${mins}m`);
  }
}

function logs(opts) {
  const id = resolveId(opts.id);
  const n = opts.lines ?? 80;
  const filter = opts.errors ? /error|exception|unhandled|failed/i : null;
  for (const name of ["app.log", "worker.log"]) {
    console.log(`── ${name}`);
    console.log(tail(join(QA_DIR, id, name), n, filter).join("\n"));
  }
}

async function e2e(opts, args) {
  const s = readState(resolveId(opts.id));
  if (!isRunning(s)) die(`Session ${s.id} is not running.`);
  if (s.mode === "dev") {
    console.warn(
      "Warning: dev mode compiles routes on first hit; prefer --prod for e2e.",
    );
  }
  const child = spawn(
    "pnpm",
    ["exec", "playwright", "test", "--project=chromium", ...args],
    {
      cwd: ROOT,
      shell: IS_WIN,
      stdio: "inherit",
      env: { ...process.env, CI: "1", E2E_BASE_URL: s.url },
    },
  );
  child.on("close", (code) => process.exit(code ?? 1));
}

async function stop(opts, { quiet = false } = {}) {
  const ids = opts.all
    ? sessionIds().filter((id) => !readState(id).stoppedAt)
    : [resolveId(opts.id)];
  const env = readEnvLocal();
  for (const id of ids) {
    const s = readState(id);
    for (const pid of Object.values(s.pids ?? {})) await killTree(pid);
    if (!opts.keepDb && env.DATABASE_URL) await dropDb(env.DATABASE_URL, s.db);
    s.stoppedAt = new Date().toISOString();
    writeState(s);
    if (!quiet) {
      console.log(
        `Stopped ${id}${opts.keepDb ? "" : `, dropped ${s.db}`}. Logs kept in work-tmp/qa/${id}`,
      );
    }
  }
}

function clean() {
  if (!existsSync(QA_DIR)) return;
  for (const id of readdirSync(QA_DIR)) {
    if (!statSync(join(QA_DIR, id)).isDirectory()) continue;
    const s = readState(id); // null when a start crashed before writing state
    if (!s || !isRunning(s)) {
      rmSync(join(QA_DIR, id), { recursive: true, force: true });
      console.log(`Removed ${id}`);
    }
  }
}

function help() {
  console.log(`Usage: pnpm qa <command> [options]

  start [--prod] [--port <n>] [--url <origin>] [--flag KEY=VALUE]... [--no-worker] [--name <label>]
  status
  logs  [--id <id>] [--errors] [--lines <n>]
  e2e   [--id <id>] [playwright args...]
  stop  [--id <id> | --all] [--keep-db]
  clean   remove folders of sessions that are no longer running`);
}

const [command, ...argv] = process.argv.slice(2);
const { opts, rest } = parseArgs(argv);
const commands = {
  start: () => start(opts),
  status,
  logs: () => logs(opts),
  e2e: () => e2e(opts, rest),
  stop: () => stop(opts),
  clean,
};
const fn = commands[command];
if (!fn) {
  help();
  process.exit(command && command !== "help" ? 1 : 0);
}
await fn();
