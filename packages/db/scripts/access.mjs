// The database roles, their rights and their memberships: the one place that sets them.
// Runs at every db-sync start, after the migrations, so a table added by any migration gets
// its rights here and a restored or hand-edited database is repaired. No GRANT, REVOKE or
// ROLE statement belongs in a migration.
//
// opentab_app: what the web app and the worker run as. Row-level security applies.
// opentab_system: cross-org sweeps only, with the narrow grants listed below.
// opentab_backup: reads every table and sequence for pg_dump, writes nothing. Nobody logs in as it
// by default; opentab_system reaches it with SET ROLE only (it does not inherit its rights).
//
// Scope: our two schemas (public and drizzle) and the database itself, and the drift or mistakes
// that can happen there. Another application's schema, an extension's schema or objects, and a
// superuser who hands out rights on purpose are not looked at, changed or warned about; only
// opentab_backup is also given read rights there, so that a dump covers them.
// Needs PostgreSQL 16 (pg_auth_members.inherit_option and set_option).
const ROLES = {
  opentab_app: { bypassrls: false },
  opentab_system: { bypassrls: true },
  opentab_backup: { bypassrls: true },
};
const NAMES = Object.keys(ROLES);
const SCHEMAS = ["public", "drizzle"];
const DOCS = "docs/self-hosting.md#database-roles";
const LOCK = 924001;

// opentab_app: every table, view and sequence of public, except where listed here.
const APP_RIGHTS = "SELECT, INSERT, UPDATE, DELETE";
const APP_TABLE_RIGHTS = {
  // Reference tables are written by migrations only.
  expense_group: "SELECT",
  tax_rate: "SELECT",
  // Append-only: the app adds and reads audit rows, never changes or removes one.
  audit_event: "SELECT, INSERT",
  // A key is never released; only the daily purge (opentab_system) removes one.
  idempotency_key: "SELECT, INSERT, UPDATE",
};

// opentab_system: one entry per sweep. Columns are the routing keys the sweep reads;
// the per-org work then runs as opentab_app inside that org. No INSERT anywhere.
const SYSTEM_RIGHTS = [
  // Sweep: integration schedulers (which orgs have an active credential, for which country).
  {
    table: "country_integration_credential",
    columns: ["org_id", "country_code", "kind", "is_active"],
  },
  // Sweep: mailbox tick (which mailboxes are due).
  {
    table: "mailbox_account",
    columns: ["id", "org_id", "enabled", "updated_at"],
  },
  {
    table: "connector_sync_state",
    columns: ["org_id", "connector", "last_started_at", "last_error"],
  },
  // Sweep: daily purge of used idempotency keys. created_at only: never an answer.
  { table: "idempotency_key", privs: "DELETE" },
  { table: "idempotency_key", columns: ["created_at"] },
  // Sweep: daily purge of decided or expired proposals. Dates and status only: never a payload.
  { table: "proposal", privs: "DELETE" },
  { table: "proposal", columns: ["status", "decided_at", "expires_at"] },
  // Sweep: daily file clean-up (which organisations have files).
  { table: "file", columns: ["org_id"] },
  // Sweep: outbox drain (claims due rows of every org, then deletes or retries them).
  { table: "job_outbox", privs: "SELECT, UPDATE, DELETE" },
  // Sweep: expire packages (which ready packages are past their end date).
  {
    table: "accountant_package",
    columns: ["id", "org_id", "status", "expires_at", "file_path"],
  },
  // Sweep: document PDF fetch.
  {
    table: "inbox_item",
    columns: [
      "org_id",
      "source",
      "status",
      "file_id",
      "pdf_state",
      "pdf_next_attempt_at",
      "created_at",
      "updated_at",
    ],
  },
];

// Public share links: the visitor has no org yet. This function returns the ids of the
// package behind a token hash; only opentab_app may call it.
const APP_FUNCTIONS = ["resolve_share_package"];

const q = (name) => `"${name.replaceAll('"', '""')}"`;
const list = (names) => names.map((n) => `'${n}'`).join(", ");
const code = (e) => e?.code ?? e?.cause?.code;
// The words GRANT, REVOKE and ALTER use for each kind of object (a column is part of its table).
const KW = {
  TABLE: "TABLE",
  COLUMN: "TABLE",
  SEQUENCE: "SEQUENCE",
  ROUTINE: "ROUTINE",
  SCHEMA: "SCHEMA",
  DATABASE: "DATABASE",
};
const FLAGS = {
  rolsuper: "SUPERUSER",
  rolcreaterole: "CREATEROLE",
  rolcreatedb: "CREATEDB",
  rolreplication: "REPLICATION",
  rolbypassrls: "BYPASSRLS",
};
const DEFAULT_KINDS = {
  r: "TABLES",
  S: "SEQUENCES",
  f: "FUNCTIONS",
  T: "TYPES",
  n: "SCHEMAS",
};

// Every object of ours that can hold a right (relations, columns, routines, schemas, the
// database), with its owner and ACL. A NULL ACL is the built-in default (acldefault): the owner
// everything, and PUBLIC EXECUTE on routines and CONNECT, TEMPORARY on the database.
const notExtension = (cls, alias) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = '${cls}'::regclass AND x.objid = ${alias}.oid AND x.deptype = 'e')`;
const inRelations = `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace`;
const ours = (cls, alias) =>
  `n.nspname IN (${list(SCHEMAS)}) AND ${notExtension(cls, alias)}`;
const ACL_QUERY = `
  SELECT s.kind, s.obj, s.col, o.rolname AS owner, current_user AS me,
         CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE ge.rolname END AS grantee, gr.rolname AS grantor,
         a.privilege_type AS priv, a.is_grantable AS grantable, s.secdef,
         pg_has_role(current_user, s.owner, 'USAGE') AS can
  FROM (
    SELECT CASE WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind, format('%I.%I', n.nspname, c.relname) AS obj,
           '' AS col, c.relowner AS owner, false AS secdef,
           coalesce(c.relacl, acldefault((CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END)::"char", c.relowner)) AS acl
    FROM ${inRelations} WHERE ${ours("pg_class", "c")} AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
    UNION ALL
    SELECT 'COLUMN', format('%I.%I', n.nspname, c.relname), a.attname::text, c.relowner, false, a.attacl
    FROM ${inRelations} JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE ${ours("pg_class", "c")} AND c.relkind IN ('r', 'p', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'ROUTINE', format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)), '', p.proowner, p.prosecdef,
           coalesce(p.proacl, acldefault('f', p.proowner))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${ours("pg_proc", "p")} AND p.prokind <> 'a'
    UNION ALL
    SELECT 'SCHEMA', quote_ident(n.nspname), '', n.nspowner, false, coalesce(n.nspacl, acldefault('n', n.nspowner))
    FROM pg_namespace n WHERE n.nspname IN (${list(SCHEMAS)})
    UNION ALL
    SELECT 'DATABASE', quote_ident(datname), '', datdba, false, coalesce(datacl, acldefault('d', datdba))
    FROM pg_database WHERE datname = current_database()
  ) s
  JOIN pg_roles o ON o.oid = s.owner
  LEFT JOIN LATERAL aclexplode(s.acl) a
    ON (a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN (${list(NAMES)})))
  LEFT JOIN pg_roles ge ON ge.oid = a.grantee
  LEFT JOIN pg_roles gr ON gr.oid = a.grantor`;

// What a dump reads: every relation outside the system schemas, except extension members whose
// data is not dumped (pg_dump does read an extension's configuration tables).
const BACKUP_RELATIONS = `FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
  AND (${notExtension("pg_class", "c")} OR c.oid IN (SELECT unnest(extconfig) FROM pg_extension WHERE extconfig IS NOT NULL))`;

/**
 * The relations opentab_backup cannot read (no SELECT, or no USAGE on their schema), in any
 * schema, with the owners who can fix it. Empty when the role does not exist.
 */
export async function unreadableRelations(run) {
  return run(`
    SELECT format('%I.%I', n.nspname, c.relname) AS name, quote_ident(n.nspname) AS schema,
           o.rolname AS owner, so.rolname AS schema_owner,
           has_schema_privilege('opentab_backup', n.oid, 'USAGE') AS usage
    ${BACKUP_RELATIONS.replace("WHERE", "JOIN pg_roles o ON o.oid = c.relowner JOIN pg_roles so ON so.oid = n.nspowner WHERE")}
    AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'opentab_backup')
    AND NOT (has_schema_privilege('opentab_backup', n.oid, 'USAGE') AND has_table_privilege('opentab_backup', c.oid, 'SELECT'))
    ORDER BY 1`);
}

/**
 * Brings the roles, memberships and rights to the target above. `run(sql)` runs one
 * statement in the caller's transaction and resolves to its rows. Repairs what this user may
 * repair, warns about a role it may not create, and throws, with the SQL that fixes it and the
 * user who runs it, when something wrong or missing is left.
 * `backupLogin` is the login backups switch roles from: undefined for this user, a name for the
 * user of SYSTEM_DATABASE_URL, null when BACKUP_DATABASE_URL is set (nothing to switch).
 */
export async function applyAccess(run, { warn, backupLogin }) {
  const [{ v, n }] = await run(
    "SELECT current_setting('server_version') AS v, current_setting('server_version_num')::int AS n",
  );
  if (Number(n) < 160000) {
    throw new Error(
      `PostgreSQL 16 or newer is required, this server is ${v}.\nSee ${DOCS}.`,
    );
  }

  // A refused statement aborts the transaction unless it runs inside a savepoint.
  // Returns the error when the statement was refused (42501) or the code is in `ignore`.
  const attempt = async (stmts, ignore = []) => {
    await run("SAVEPOINT access_step");
    try {
      for (const s of [].concat(stmts)) await run(s);
      await run("RELEASE SAVEPOINT access_step");
      return null;
    } catch (e) {
      if (!["42501", ...ignore].includes(code(e))) throw e;
      await run("ROLLBACK TO SAVEPOINT access_step");
      return e;
    }
  };
  const steps = (groups) =>
    `${[...groups].map(([who, sql]) => `Run as ${who}:\n${[...sql].map((t) => `${t};`).join("\n")}`).join("\n")}\nSee ${DOCS}.`;
  // What is still wrong at the end: one line each, and the SQL per user who can run it.
  const facts = new Set();
  const todo = new Map();
  const problem = (fact, who, ...sql) => {
    facts.add(fact);
    todo.set(who, new Set([...(todo.get(who) ?? []), ...sql]));
  };

  await run(`SELECT pg_advisory_xact_lock(${LOCK})`);

  // 1. Roles and their flags.
  const readRoles = () =>
    run(
      `SELECT rolname, ${Object.keys(FLAGS)} FROM pg_roles WHERE rolname IN (${list(NAMES)})`,
    );
  const wants = (name, col) => col === "rolbypassrls" && ROLES[name].bypassrls;
  const wrong = (r) =>
    Object.keys(FLAGS)
      .filter((c) => r[c] !== wants(r.rolname, c))
      .map((c) => (wants(r.rolname, c) ? "" : "NO") + FLAGS[c]);
  const createRole = (name) =>
    `CREATE ROLE ${q(name)} NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION ${ROLES[name].bypassrls ? "" : "NO"}BYPASSRLS`;
  // Created here, but the caller rolls everything back when we stop, so the printed SQL starts with them.
  const created = [];
  let present = await readRoles();
  for (const name of NAMES.filter(
    (n) => !present.some((r) => r.rolname === n),
  )) {
    const stmt = createRole(name);
    // Losing the race to another database of this cluster (42710, or 23505 on the name index) is fine.
    const err = await attempt(stmt, ["42710", "23505"]);
    if (!err) created.push(stmt);
    if (code(err) === "42501") {
      warn(
        `role ${name} is missing and this user may not create it.\n${steps([["a superuser", [stmt]]])}`,
      );
    }
  }
  const alter = (r) => `ALTER ROLE ${q(r.rolname)} ${wrong(r).join(" ")}`;
  for (const r of (await readRoles()).filter((x) => wrong(x).length > 0)) {
    await attempt(alter(r));
  }
  present = await readRoles();
  for (const r of present.filter((x) => wrong(x).length > 0)) {
    // Only a role without BYPASSRLS that needs it is safe to run on: sweeps see nothing, and a
    // dump stops with an error instead of writing a file.
    const safe = ROLES[r.rolname].bypassrls && wrong(r).join() === "BYPASSRLS";
    if (safe) {
      warn(
        `${r.rolname} has wrong flags.\n${steps([["a superuser", [alter(r)]]])}`,
      );
    } else {
      problem(`${r.rolname} has wrong flags`, "a superuser", alter(r));
    }
  }
  const roles = present.map((r) => r.rolname);

  // 2. Memberships. Our roles are members of nothing, except opentab_system in opentab_backup
  // (SET only). Nobody gets rights through them except operator logins, which are left alone
  // (docs/self-hosting.md), and nobody but opentab_system may switch to opentab_backup.
  const [{ self, superuser }] = await run(
    "SELECT current_user AS self, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user",
  );
  const isBackupSet = (m) =>
    m.role === "opentab_backup" && m.member === "opentab_system";
  const wanted = (m) => isBackupSet(m) && m.set && !m.inherit && !m.admin;
  // The web app and the worker switch to opentab_app from their login, which is this user on a
  // standard install: it keeps exactly this one self-grant, SET only (it does not inherit the
  // rights). A superuser needs none.
  const isAppSwitch = (m) =>
    m.role === "opentab_app" &&
    m.member === self &&
    m.self_grant &&
    m.set &&
    !m.inherit &&
    !m.admin;
  const memberships = () =>
    run(`
      SELECT r.rolname AS role, mem.rolname AS member, g.rolname AS grantor,
             m.member = m.grantor AND (m.inherit_option OR m.set_option) AS self_grant,
             m.admin_option AS admin, m.inherit_option AS inherit, m.set_option AS set
      FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles mem ON mem.oid = m.member
      JOIN pg_roles g ON g.oid = m.grantor
      WHERE r.rolname IN (${list(NAMES)}) OR mem.rolname IN (${list(NAMES)})`);
  const wrongMember = async () =>
    (await memberships()).filter(
      (m) =>
        !wanted(m) &&
        !(isAppSwitch(m) && !superuser) &&
        (NAMES.includes(m.member) ||
          m.self_grant ||
          (m.role === "opentab_backup" && (m.inherit || m.set))),
    );
  const revokeMember = (m) =>
    `REVOKE ${q(m.role)} FROM ${q(m.member)} GRANTED BY ${q(m.grantor)} CASCADE`;
  for (const m of await wrongMember()) await attempt(revokeMember(m));
  for (const m of await wrongMember()) {
    problem(
      `${m.member} is still a member of ${m.role}`,
      "a superuser",
      revokeMember(m),
    );
  }
  if (
    roles.includes("opentab_app") &&
    !superuser &&
    !(await memberships()).some(isAppSwitch)
  ) {
    // Refused when this user has no ADMIN OPTION on the role: the scope warns with the SQL.
    await attempt(
      `GRANT "opentab_app" TO ${q(self)} WITH INHERIT FALSE, SET TRUE`,
    );
  }
  if (
    roles.includes("opentab_backup") &&
    roles.includes("opentab_system") &&
    !(await memberships()).some(wanted)
  ) {
    const stmt =
      'GRANT "opentab_backup" TO "opentab_system" WITH INHERIT FALSE, SET TRUE';
    if (await attempt(stmt)) {
      warn(
        `opentab_system may not switch to opentab_backup, so backups made as it fail.\n${steps([["a superuser", [stmt]]])}`,
      );
    }
  }

  // Backups switch to opentab_backup from one login: BACKUP_DATABASE_URL needs no switch,
  // otherwise SYSTEM_DATABASE_URL, otherwise this user. A login that may not switch gets a
  // success here and a failed backup later, so say it now, with every statement that is needed.
  if (backupLogin !== null) {
    const [{ me }] = await run("SELECT current_user AS me");
    const login = backupLogin ?? me;
    const lit = (name) => `'${name.replaceAll("'", "''")}'`;
    const [{ exists, can, inSystem }] = await run(`
      SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(login)}) AS exists,
             CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(login)}) AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'opentab_backup')
               THEN pg_has_role(${lit(login)}, 'opentab_backup', 'SET') ELSE false END AS can,
             CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(login)}) AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'opentab_system')
               THEN pg_has_role(${lit(login)}, 'opentab_system', 'MEMBER') ELSE false END AS "inSystem"`);
    if (!can) {
      // In the order that works: the roles, the membership, then the login.
      const todo = ["opentab_system", "opentab_backup"]
        .filter((name) => !roles.includes(name))
        .map(createRole);
      if (!(
        roles.includes("opentab_backup") &&
        roles.includes("opentab_system") &&
        (await memberships()).some(wanted)
      )) {
        todo.push(
          'GRANT "opentab_backup" TO "opentab_system" WITH INHERIT FALSE, SET TRUE',
        );
      }
      const own = backupLogin === undefined;
      const create = `CREATE ROLE ${own ? "opentab_worker" : q(login)} LOGIN PASSWORD '<password>' NOSUPERUSER BYPASSRLS IN ROLE opentab_system`;
      if (own || !exists) todo.push(create);
      else if (!inSystem) todo.push(`GRANT "opentab_system" TO ${q(login)}`);
      const why = roles.includes("opentab_backup")
        ? `${login} may not switch to opentab_backup`
        : "opentab_backup does not exist";
      const then = own
        ? "Then run db-sync again, and set SYSTEM_DATABASE_URL to postgres://opentab_worker:<password>@<host>:5432/<database>, or set BACKUP_DATABASE_URL to a login that can read every table."
        : "Then run db-sync again, or set BACKUP_DATABASE_URL to a login that can read every table.";
      warn(
        `backups will fail with "permission denied to set role": ${why}.\n${steps([["a superuser", todo]]).replace(/\nSee /, `\n${then}\nSee `)}`,
      );
    }
  }

  // 3. Default privileges: new tables get their rights from step 4, not from the owner's defaults.
  const defaultsSql = (d) =>
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${q(d.owner)}${d.schema ? ` IN SCHEMA ${q(d.schema)}` : ""} REVOKE ALL ON ${DEFAULT_KINDS[d.kind]} FROM ${q(d.grantee)}`;
  const defaults = () =>
    run(`
      SELECT o.rolname AS owner, n.nspname AS schema, d.defaclobjtype AS kind, g.rolname AS grantee
      FROM pg_default_acl d
      JOIN pg_roles o ON o.oid = d.defaclrole
      LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace,
      LATERAL aclexplode(d.defaclacl) a
      JOIN pg_roles g ON g.oid = a.grantee
      WHERE g.rolname IN (${list(NAMES)}) AND (d.defaclnamespace = 0 OR n.nspname IN (${list(SCHEMAS)}))`);
  for (const d of await defaults()) await attempt(defaultsSql(d));
  for (const d of await defaults()) {
    problem(
      `${d.grantee} has default privileges of ${d.owner}`,
      d.owner,
      defaultsSql(d),
    );
  }

  // 4. The one wanted list: every right our roles must hold, one entry per object, column and privilege.
  let rows = await run(ACL_QUERY);
  const objects = [
    ...new Map(rows.map((r) => [`${r.kind}|${r.obj}|${r.col}`, r])).values(),
  ];
  const inPublic = (kind) =>
    objects.filter((o) => o.kind === kind && o.obj.startsWith("public."));
  const tables = inPublic("TABLE").map((o) => o.obj);
  const wantedList = [];
  const want = (kind, objs, grantee, privs, cols = [""]) => {
    if (!roles.includes(grantee)) return;
    for (const obj of objs) {
      for (const col of cols) {
        for (const priv of privs.split(", ")) {
          wantedList.push({ kind, obj, col, grantee, priv });
        }
      }
    }
  };
  const mustExist = (what, found) => {
    if (!found)
      throw new Error(`${what} does not exist; the migrations did not run`);
  };
  for (const t of Object.keys(APP_TABLE_RIGHTS)) {
    mustExist(
      `APP_TABLE_RIGHTS names ${t}, which`,
      tables.includes(`public.${t}`),
    );
  }
  for (const t of tables) {
    want(
      "TABLE",
      [t],
      "opentab_app",
      APP_TABLE_RIGHTS[t.slice(7)] ?? APP_RIGHTS,
    );
  }
  want(
    "SEQUENCE",
    inPublic("SEQUENCE").map((o) => o.obj),
    "opentab_app",
    "USAGE, SELECT",
  );
  for (const fname of APP_FUNCTIONS) {
    const found = inPublic("ROUTINE").filter((o) =>
      o.obj.startsWith(`public.${fname}(`),
    );
    mustExist(`function ${fname}`, found.length > 0);
    want(
      "ROUTINE",
      found.map((o) => o.obj),
      "opentab_app",
      "EXECUTE",
    );
  }
  for (const r of SYSTEM_RIGHTS) {
    const t = `public.${r.table}`;
    mustExist(`SYSTEM_RIGHTS names ${r.table}, which`, tables.includes(t));
    for (const c of r.columns ?? []) {
      const has = objects.some(
        (o) => o.kind === "COLUMN" && o.obj === t && o.col === c,
      );
      mustExist(`SYSTEM_RIGHTS names ${r.table}.${c}, which`, has);
    }
    want(
      r.columns ? "COLUMN" : "TABLE",
      [t],
      "opentab_system",
      r.privs ?? "SELECT",
      r.columns,
    );
  }
  for (const role of NAMES) want("SCHEMA", ["public"], role, "USAGE");
  // opentab_backup: read everything in both schemas (pg_dump also reads sequences).
  want("SCHEMA", ["drizzle"], "opentab_backup", "USAGE");
  for (const kind of ["TABLE", "SEQUENCE"]) {
    const found = objects.filter((o) => o.kind === kind).map((o) => o.obj);
    want(kind, found, "opentab_backup", "SELECT");
  }

  const key = (r) => `${r.kind}|${r.obj}|${r.col}|${r.grantee}|${r.priv}`;
  // Allowed, not required: PostgreSQL gives PUBLIC the right to connect and to use schema public.
  const allowed = new Set(wantedList.map(key)).add(
    "SCHEMA|public||PUBLIC|USAGE",
  );
  const db = objects.find((o) => o.kind === "DATABASE").obj;
  for (const who of ["PUBLIC", ...NAMES]) {
    for (const priv of ["CONNECT", "TEMPORARY"]) {
      allowed.add(`DATABASE|${db}||${who}|${priv}`);
    }
  }
  const grantSql = (e, objs) =>
    `GRANT ${e.priv}${e.col ? ` (${q(e.col)})` : ""} ON ${KW[e.kind]} ${objs.join(", ")} TO ${q(e.grantee)}`;
  const wide = (all) =>
    all.filter(
      (r) =>
        r.priv &&
        r.grantee !== r.owner &&
        // A plain function keeps PostgreSQL's default PUBLIC EXECUTE; a SECURITY DEFINER one does not.
        !(r.kind === "ROUTINE" && r.grantee === "PUBLIC" && !r.secdef) &&
        (!allowed.has(key(r)) || r.grantable),
    );
  const revokeSql = (r) =>
    `REVOKE ${r.grantable && allowed.has(key(r)) ? "GRANT OPTION FOR " : ""}${r.priv}${r.col ? ` (${q(r.col)})` : ""} ON ${KW[r.kind]} ${r.obj} FROM ${r.grantee === "PUBLIC" ? "PUBLIC" : q(r.grantee)} CASCADE`;
  // A right granted by a third role is only removed by that role.
  const asGrantor = (r) =>
    r.grantor === r.owner || r.grantor === r.me
      ? [revokeSql(r)]
      : [`SET ROLE ${q(r.grantor)}`, revokeSql(r), "RESET ROLE"];

  // 5. Repair: remove what is not wanted (ours and PUBLIC), then grant what is, one statement
  // per kind, role, privilege and column.
  const publicBefore = wide(rows).filter((r) => r.grantee === "PUBLIC");
  for (const r of wide(rows)) await attempt(asGrantor(r));
  for (const g of Map.groupBy(
    wantedList,
    (e) => `${e.kind}|${e.grantee}|${e.priv}|${e.col}`,
  ).values()) {
    // One refused object must not keep the others from their rights.
    if (
      await attempt(
        grantSql(
          g[0],
          g.map((e) => e.obj),
        ),
      )
    ) {
      for (const e of g) await attempt(grantSql(e, [e.obj]));
    }
  }

  // 5b. opentab_backup reads the schemas this script does not manage too, where this user may grant.
  if (roles.includes("opentab_backup")) {
    const other = await run(`
      SELECT format('%I.%I', n.nspname, c.relname) AS obj, quote_ident(n.nspname) AS schema,
             pg_has_role(current_user, c.relowner, 'USAGE') AS can_rel,
             pg_has_role(current_user, n.nspowner, 'USAGE') AS can_schema,
             has_schema_privilege('opentab_backup', n.oid, 'USAGE') AS usage,
             has_table_privilege('opentab_backup', c.oid, 'SELECT') AS read
      ${BACKUP_RELATIONS} AND n.nspname NOT IN (${list(SCHEMAS)})`);
    const schemas = other.filter((r) => !r.usage && r.can_schema);
    for (const sch of new Set(schemas.map((r) => r.schema))) {
      await attempt(`GRANT USAGE ON SCHEMA ${sch} TO "opentab_backup"`);
    }
    const unread = other.filter((r) => !r.read && r.can_rel).map((r) => r.obj);
    const readSql = (objs) =>
      `GRANT SELECT ON TABLE ${objs.join(", ")} TO "opentab_backup"`;
    if (unread.length && (await attempt(readSql(unread)))) {
      for (const obj of unread) await attempt(readSql([obj]));
    }
  }

  // 6. Ask again and compare both ways with the wanted list; what is left is an error.
  rows = await run(ACL_QUERY);
  for (const r of rows.filter(
    (x) => NAMES.includes(x.owner) && x.kind !== "COLUMN",
  )) {
    problem(
      `${r.owner} owns ${r.obj}`,
      "a superuser",
      // One statement per role: a sequence linked to a table cannot be moved on its own.
      `REASSIGN OWNED BY ${q(r.owner)} TO ${q(r.me)}`,
    );
  }
  // PUBLIC rights we removed: say so, with what an operator gives their own reporting login instead.
  const stillWide = new Set(wide(rows).map((r) => `${key(r)}|${r.grantor}`));
  for (const r of publicBefore.filter(
    (x) => !stillWide.has(`${key(x)}|${x.grantor}`),
  )) {
    const on = `${r.obj}${r.col ? `.${r.col}` : ""}`;
    warn(
      `removed PUBLIC ${r.priv} on ${on}. To let a reporting login read it, run as its owner: ${grantSql({ ...r, grantee: "<login>" }, [r.obj]).replace('"<login>"', "<login>")}. See ${DOCS}.`,
    );
  }
  const who = (role) =>
    role === "pg_database_owner" ? "the database owner" : role;
  for (const r of wide(rows)) {
    const on = `${r.obj}${r.col ? `.${r.col}` : ""}`;
    problem(
      `${r.grantee} holds ${r.priv} on ${on}, more than wanted`,
      who(r.grantor),
      ...asGrantor(r),
    );
  }
  const have = new Set(rows.filter((r) => r.priv).map(key));
  const info = new Map(objects.map((o) => [`${o.kind}|${o.obj}|${o.col}`, o]));
  for (const e of wantedList) {
    // PUBLIC's USAGE on schema public counts.
    if (
      have.has(key(e)) ||
      (e.kind === "SCHEMA" && have.has(key({ ...e, grantee: "PUBLIC" })))
    )
      continue;
    const on = `${e.obj}${e.col ? `.${e.col}` : ""}`;
    const o = info.get(`${e.kind}|${e.obj}|${e.col}`);
    const fact = `${e.grantee} lacks ${e.priv} on ${on}`;
    // An object of a role this user cannot act for is another tool's: the owner decides.
    if (o.can) problem(fact, who(o.owner), grantSql(e, [e.obj]));
    else if (e.grantee !== "opentab_backup")
      warn(
        `${fact}; it belongs to ${o.owner}.\n${steps([[o.owner, [grantSql(e, [e.obj])]]])}`,
      );
  }
  // What no repair above could reach: the backup would stop with a permission error.
  const lost = roles.includes("opentab_backup")
    ? await unreadableRelations(run)
    : [];
  if (lost.length > 0) {
    const fixes = new Map();
    const add = (who, text) =>
      fixes.set(who, new Set([...(fixes.get(who) ?? []), text]));
    for (const r of lost) {
      if (!r.usage) {
        add(
          r.schema_owner,
          `GRANT USAGE ON SCHEMA ${r.schema} TO "opentab_backup"`,
        );
      }
      add(r.owner, `GRANT SELECT ON TABLE ${r.name} TO "opentab_backup"`);
    }
    warn(
      `opentab_backup cannot read ${lost.map((r) => r.name).join(", ")}, so a backup fails until it can.\n${steps(fixes)}`,
    );
  }
  if (facts.size > 0) {
    const all = new Map([["a user with CREATEROLE", created], ...todo]);
    throw new Error(
      `${[...facts].join("\n")}\n${steps(created.length ? all : todo)}`,
    );
  }
}
