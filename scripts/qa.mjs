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
  createWriteStream,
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
import {
  DB_PREFIX,
  alive,
  buildSessionIds,
  isRunning,
  parseArgs,
  readEnvLocal as readEnvFile,
  redact,
  withDatabase,
} from "./qa-lib.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const QA_DIR = join(ROOT, "work-tmp", "qa");
const LATEST_FILE = join(QA_DIR, "latest");
const ENV_LOCAL = join(ROOT, "apps", "web", ".env.local");
const IS_WIN = process.platform === "win32";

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

// Binds ENV_LOCAL so callers don't pass the path; qa-lib's version takes it for tests.
function readEnvLocal() {
  return readEnvFile(ENV_LOCAL);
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

// ── commands ───────────────────────────────────────────────────────────────

async function start(opts) {
  const env = readEnvLocal();
  if (!env.DATABASE_URL) die("DATABASE_URL is missing in apps/web/.env.local.");
  if (!env.REDIS_URL) die("REDIS_URL is missing in apps/web/.env.local.");

  const { id, db } = buildSessionIds(opts.name);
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
  // Tee the output to e2e.log and write the exit code to e2e-exit when the run
  // ends, so a long run can be checked by reading one file (see the
  // debugging-opentab skill). A stale marker from an earlier run is removed
  // first, so the marker only exists once this run is finished.
  const dir = join(QA_DIR, s.id);
  const marker = join(dir, "e2e-exit");
  rmSync(marker, { force: true });
  const log = createWriteStream(join(dir, "e2e.log"));
  const finish = (code) => {
    log.end(() => {
      writeFileSync(marker, `${code}\n`);
      process.exit(code);
    });
  };
  const child = spawn(
    "pnpm",
    ["exec", "playwright", "test", "--project=chromium", ...args],
    {
      cwd: ROOT,
      shell: IS_WIN,
      stdio: ["inherit", "pipe", "pipe"],
      env: { ...process.env, CI: "1", E2E_BASE_URL: s.url },
    },
  );
  child.stdout.on("data", (d) => {
    process.stdout.write(d);
    log.write(d);
  });
  child.stderr.on("data", (d) => {
    process.stderr.write(d);
    log.write(d);
  });
  // Ctrl-C or kill: stop Playwright and leave 130 so a poller never waits
  // forever on a marker that would otherwise never be written.
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      child.kill();
      finish(130);
    });
  }
  child.on("error", () => finish(1));
  child.on("close", (code) => finish(code ?? 1));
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
let parsed;
try {
  parsed = parseArgs(argv);
} catch (e) {
  die(e.message);
}
const { opts, rest } = parsed;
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
