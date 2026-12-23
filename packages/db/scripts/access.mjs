// The database roles, their rights and their memberships: the one place that sets them.
// Runs at every db-sync start, after the migrations, so a table added by any migration gets
// its rights here and a restored or hand-edited database is repaired. No GRANT, REVOKE or
// ROLE statement belongs in a migration.
//
// opentab_app: what the web app and the worker run as. Row-level security applies.
// opentab_system: cross-org sweeps only, with the narrow grants listed below.
//
// Scope: the check at the end guards against drift and mistakes in OUR schemas (tables, columns,
// sequences, routines, schemas, database, ownership, PUBLIC). It does not look for a superuser who
// hands out rights on system catalogs on purpose: whoever can do that already owns the database.
const ROLES = {
  opentab_app: { bypassrls: false },
  opentab_system: { bypassrls: true },
};
const NAMES = Object.keys(ROLES);
const DOCS = "docs/self-hosting.md#database-roles";
const LOCK = 924001;

// opentab_app: every table, view and sequence of public, except where listed here.
const APP_RIGHTS = "SELECT, INSERT, UPDATE, DELETE";
const APP_TABLE_RIGHTS = {
  // Reference tables are written by migrations only.
  expense_group: "SELECT",
};

// opentab_system: one entry per sweep. Columns are the routing keys the sweep reads;
// the per-org work then runs as opentab_app inside that org. No INSERT anywhere.
const SYSTEM_RIGHTS = [
  // Sweep: myDATA schedulers (which orgs have an active credential).
  {
    table: "country_integration_credential",
    columns: ["org_id", "kind", "is_active"],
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
  // Sweep: outbox drain (claims due rows of every org, then deletes or retries them).
  { table: "job_outbox", privs: "SELECT, UPDATE, DELETE" },
  // Sweep: expire packages (which ready packages are past their end date).
  {
    table: "accountant_package",
    columns: ["id", "org_id", "status", "expires_at", "file_path"],
  },
  // Sweeps: document PDF fetch, and removal of old files of mail that was not an invoice.
  {
    table: "inbound_document",
    columns: [
      "org_id",
      "source",
      "status",
      "file_path",
      "pdf_state",
      "pdf_next_attempt_at",
      "ignore_reason",
      "amount",
      "created_at",
      "updated_at",
    ],
  },
];

// Public share links: the visitor has no org yet. This function returns the ids of the
// package behind a token hash; only opentab_app may call it.
const APP_FUNCTIONS = ["resolve_share_package"];

const schemas = (...lists) => [...new Set(lists.flat().map((o) => o.schema))];
// How an ACL entry spells each privilege; an entry for PUBLIC has no role name before the `=`.
const ACL_LETTER = {
  SELECT: "r",
  INSERT: "a",
  UPDATE: "w",
  DELETE: "d",
  TRUNCATE: "D",
  REFERENCES: "x",
  TRIGGER: "t",
  USAGE: "U",
  CREATE: "C",
  EXECUTE: "X",
  CONNECT: "c",
  TEMPORARY: "T",
};
// Functions and procedures take the same statements through ROUTINE; a column is part of its table.
const sqlKind = (kind) =>
  ({ COLUMN: "TABLE", FUNCTION: "ROUTINE" })[kind] ?? kind;
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const inList = (names) => names.map((n) => `'${n}'`).join(", ");
const KINDS = {
  r: "TABLES",
  S: "SEQUENCES",
  f: "FUNCTIONS",
  T: "TYPES",
  n: "SCHEMAS",
};

/**
 * Brings the roles, memberships and rights to the target above. `run(sql)` runs one
 * statement in the caller's transaction and resolves to its rows. Throws when a wrong
 * right cannot be removed; warns (and goes on) when the connected user may not set a right.
 */
export async function applyAccess(run, { warn }) {
  const failed = (e) => (e?.code ?? e?.cause?.code) === "42501";
  // A refused statement (42501) aborts the transaction unless it runs inside a savepoint.
  const attempt = async (stmt) => {
    await run("SAVEPOINT access_step");
    try {
      await run(stmt);
      await run("RELEASE SAVEPOINT access_step");
      return null;
    } catch (e) {
      if (!failed(e)) throw e;
      await run("ROLLBACK TO SAVEPOINT access_step");
      return e;
    }
  };
  const how = (stmts, who) =>
    `Run as ${who}: ${stmts.join("; ")}. See ${DOCS}.`;

  await run(`SELECT pg_advisory_xact_lock(${LOCK})`);

  // 1. Roles and their flags.
  const readRoles = () =>
    run(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN (${inList(NAMES)})`,
    );
  let present = await readRoles();
  for (const name of NAMES) {
    if (present.some((r) => r.rolname === name)) continue;
    const bypass = ROLES[name].bypassrls ? "BYPASSRLS" : "NOBYPASSRLS";
    const sqlText = `CREATE ROLE ${q(name)} NOLOGIN NOSUPERUSER ${bypass}`;
    if (await attempt(sqlText)) {
      warn(
        `role ${name} is missing and this user may not create it. ${how([sqlText], "a superuser")}`,
      );
    }
  }
  present = await readRoles();
  for (const r of present) {
    const flags = [];
    if (r.rolsuper) flags.push("NOSUPERUSER");
    if (r.rolbypassrls !== ROLES[r.rolname].bypassrls) {
      flags.push(ROLES[r.rolname].bypassrls ? "BYPASSRLS" : "NOBYPASSRLS");
    }
    if (flags.length === 0) continue;
    await attempt(`ALTER ROLE ${q(r.rolname)} ${flags.join(" ")}`);
    const [now] = await run(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${r.rolname}'`,
    );
    if (now.rolsuper || now.rolbypassrls !== ROLES[r.rolname].bypassrls) {
      const msg = `role ${r.rolname} has wrong flags. ${how([`ALTER ROLE ${q(r.rolname)} ${flags.join(" ")}`], "a superuser")}`;
      // Only a system role that lacks BYPASSRLS is safe to run on: its sweeps see nothing.
      if (now.rolsuper || r.rolname === "opentab_app") throw new Error(msg);
      warn(msg);
    }
  }
  const roles = present.map((r) => r.rolname);

  // 2. Memberships. Our roles are members of nothing and nobody gets rights through
  // them except operator logins, which are left alone (docs/self-hosting.md).
  const memberships = () =>
    run(`
      SELECT r.rolname AS role, mem.rolname AS member, g.rolname AS grantor,
             m.member = m.grantor AND (m.inherit_option OR m.set_option) AS self_grant
      FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles mem ON mem.oid = m.member
      JOIN pg_roles g ON g.oid = m.grantor
      WHERE r.rolname IN (${inList(NAMES)}) OR mem.rolname IN (${inList(NAMES)})`);
  const wrong = (m) => NAMES.includes(m.member) || m.self_grant;
  const revokeSql = (m) =>
    `REVOKE ${q(m.role)} FROM ${q(m.member)} GRANTED BY ${q(m.grantor)} CASCADE`;
  const bad = (await memberships()).filter(wrong);
  for (const m of bad) await attempt(revokeSql(m));
  const left = (await memberships()).filter(wrong);
  if (left.length > 0) {
    throw new Error(
      `${left.map((m) => `${m.member} is still a member of ${m.role}`).join(", ")}, and this user cannot remove it. ${how(left.map(revokeSql), "a superuser")}`,
    );
  }

  // 3. Default privileges: new tables get their rights from step 4, not from the owner's defaults.
  const defaultsSql = (d) =>
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${q(d.owner)}${d.schema ? ` IN SCHEMA ${q(d.schema)}` : ""} REVOKE ALL ON ${KINDS[d.kind]} FROM ${q(d.grantee)}`;
  const readDefaults = () =>
    run(`
      SELECT o.rolname AS owner, n.nspname AS schema, d.defaclobjtype AS kind, g.rolname AS grantee
      FROM pg_default_acl d
      JOIN pg_roles o ON o.oid = d.defaclrole
      LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace,
      LATERAL aclexplode(d.defaclacl) a
      JOIN pg_roles g ON g.oid = a.grantee
      WHERE g.rolname IN (${inList(NAMES)})`);
  for (const d of await readDefaults()) await attempt(defaultsSql(d));

  // 4. Rights on the objects that exist. REVOKE ALL first, so a right nobody lists is gone.
  const notExtension = (cls, alias) =>
    `NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = '${cls}'::regclass AND x.objid = ${alias}.oid AND x.deptype = 'e')`;
  const ours = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`;
  const relations = await run(`
    SELECT n.nspname AS schema, c.relname AS relname, c.relkind AS kind,
           format('%I.%I', n.nspname, c.relname) AS name,
           pg_has_role(current_user, c.relowner, 'USAGE') AS can, o.rolname AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles o ON o.oid = c.relowner
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND ${ours} AND ${notExtension("pg_class", "c")}`);
  const functions = await run(`
    SELECT n.nspname AS schema, p.proname AS fname, p.prosecdef AS secdef,
           format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS name,
           pg_has_role(current_user, p.proowner, 'USAGE') AS can, o.rolname AS owner
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles o ON o.oid = p.proowner
    WHERE p.prokind <> 'a' AND ${ours} AND ${notExtension("pg_proc", "p")}`);
  const me = (await run("SELECT current_user AS u"))[0].u;
  const skipped = [];
  const usable = (list, kind) => {
    for (const o of list) if (!o.can) skipped.push({ ...o, kind });
    return list.filter((o) => o.can);
  };
  const full = (o) => o.name;
  const tables = usable(
    relations.filter((o) => o.kind !== "S"),
    "TABLE",
  );
  const sequences = usable(
    relations.filter((o) => o.kind === "S"),
    "SEQUENCE",
  );
  const funcs = usable(functions, "FUNCTION");
  const all = roles.map(q).join(", ");
  const inPublic = (list) => list.filter((o) => o.schema === "public");
  // What each object may hold for our roles and for PUBLIC: key "KIND|object|column|grantee|privilege".
  const wanted = new Set();
  const want = (kind, obj, grantee, privs, cols = [""]) => {
    for (const p of privs.split(", ")) {
      for (const c of cols) wanted.add(`${kind}|${obj}|${c}|${grantee}|${p}`);
    }
  };
  for (const s of schemas(relations, functions))
    await attempt(`REVOKE ALL ON SCHEMA ${q(s)} FROM ${all || "PUBLIC"}`);
  if (roles.length > 0) {
    if (tables.length > 0)
      await run(`REVOKE ALL ON TABLE ${tables.map(full)} FROM ${all}`);
    if (sequences.length > 0)
      await run(`REVOKE ALL ON SEQUENCE ${sequences.map(full)} FROM ${all}`);
    for (const f of funcs)
      await run(`REVOKE ALL ON ROUTINE ${f.name} FROM ${all}`);
  }
  // A SECURITY DEFINER function runs with its owner's rights, so PUBLIC never holds EXECUTE on it.
  for (const f of funcs.filter((x) => x.secdef))
    await run(`REVOKE ALL ON ROUTINE ${f.name} FROM PUBLIC`);

  if (roles.includes("opentab_app")) {
    const groups = new Map();
    for (const t of inPublic(relations).filter((o) => o.kind !== "S")) {
      const privs = APP_TABLE_RIGHTS[t.relname] ?? APP_RIGHTS;
      want("TABLE", full(t), "opentab_app", privs);
      if (t.can) groups.set(privs, [...(groups.get(privs) ?? []), full(t)]);
    }
    for (const [privs, list] of groups)
      await run(`GRANT ${privs} ON ${list.join(", ")} TO opentab_app`);
    for (const s of inPublic(relations).filter((o) => o.kind === "S"))
      want("SEQUENCE", full(s), "opentab_app", "USAGE, SELECT");
    const seqs = inPublic(sequences).map(full);
    if (seqs.length > 0)
      await run(
        `GRANT USAGE, SELECT ON SEQUENCE ${seqs.join(", ")} TO opentab_app`,
      );
    for (const fname of APP_FUNCTIONS) {
      const found = inPublic(functions).filter((f) => f.fname === fname);
      if (found.length === 0)
        throw new Error(
          `function ${fname} is missing; the migrations did not run`,
        );
      for (const f of found) {
        want("FUNCTION", f.name, "opentab_app", "EXECUTE");
        if (f.can)
          await run(`GRANT EXECUTE ON ROUTINE ${f.name} TO opentab_app`);
      }
    }
  }
  if (roles.includes("opentab_system")) {
    for (const r of SYSTEM_RIGHTS) {
      const t = inPublic(relations).find((o) => o.relname === r.table);
      if (!t)
        throw new Error(
          `table ${r.table} is missing; the migrations did not run`,
        );
      const cols = r.columns ? ` (${r.columns.map(q).join(", ")})` : "";
      const privs = r.privs ?? "SELECT";
      if (r.columns)
        want("COLUMN", full(t), "opentab_system", privs, r.columns);
      else want("TABLE", full(t), "opentab_system", privs);
      if (t.can)
        await run(
          `GRANT ${privs
            .split(", ")
            .map((p) => p + cols)
            .join(", ")} ON ${full(t)} TO opentab_system`,
        );
    }
  }
  // Schema USAGE: skipped when the connected user may not change the schema and has it anyway.
  for (const role of roles) {
    want("SCHEMA", "public", role, "USAGE");
    const err = await attempt(`GRANT USAGE ON SCHEMA public TO ${q(role)}`);
    if (err) {
      const [ok] = await run(
        `SELECT has_schema_privilege('${role}', 'public', 'USAGE') AS ok`,
      );
      if (!ok.ok)
        warn(
          `${role} cannot use schema public. ${how([`GRANT USAGE ON SCHEMA public TO ${q(role)}`], "the owner of schema public")}`,
        );
    }
  }
  if (skipped.length > 0) {
    const fixes = skipped.map(
      (o) => `ALTER ${sqlKind(o.kind)} ${full(o)} OWNER TO ${q(me)}`,
    );
    warn(
      `${skipped.length} object(s) belong to another role, so their rights were not set: ${skipped.map((o) => `${o.owner}.${o.relname ?? o.fname}`).join(", ")}. ${how(fixes, "a superuser")}`,
    );
  }

  // 5. Ask PostgreSQL what our roles can do now, with PUBLIC, ownership and grant options counted
  // (the has_*_privilege functions), and compare it with the wanted rights. A right wider than
  // wanted stops the deploy, whichever statement or path left it; a missing one was warned about
  // above. Not checked, on purpose: direct grants on pg_catalog or extension objects (outside the
  // scope above), and a column-level grant option on a table the role may already use in full (it
  // passes on nothing a login could use without a superuser's mistake; neither role creates logins).
  // CONNECT and TEMPORARY on the database stay (PostgreSQL gives them to PUBLIC; a temp
  // table lives in the session's own schema), CREATE on it does not. SET ROLE is covered by step 2.
  const [{ db }] = await run("SELECT quote_ident(current_database()) AS db");
  want("DATABASE", db, "opentab_app", "CONNECT, TEMPORARY");
  want("DATABASE", db, "opentab_system", "CONNECT, TEMPORARY");
  const probe = (
    kind,
    { from, obj, col = "''", id, fn, privs, owner, acl, where = "TRUE" },
  ) => `
    SELECT * FROM (
      SELECT '${kind}' AS kind, ${obj} AS obj, ${col} AS col, r.rolname AS role, p.priv, ${owner} AS owner, ${acl}::text AS acl,
             ${fn}(r.rolname, ${id}, p.priv) AS eff, ${fn}(r.rolname, ${id}, p.priv || ' WITH GRANT OPTION') AS go
      FROM ${from} CROSS JOIN pg_roles r CROSS JOIN (VALUES ${privs.map((p) => `('${p}')`).join(", ")}) AS p(priv)
      WHERE r.rolname IN (${inList(NAMES)}) AND ${where}) x
    WHERE eff OR go`;
  const rel = `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles o ON o.oid = c.relowner`;
  const relName = `format('%I.%I', n.nspname, c.relname)`;
  const relWhere = `${ours} AND ${notExtension("pg_class", "c")}`;
  const TABLE_PRIVS = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
  ];
  const effective = (
    await Promise.all([
      run(
        probe("TABLE", {
          from: rel,
          obj: relName,
          id: "c.oid",
          fn: "has_table_privilege",
          privs: TABLE_PRIVS,
          owner: "o.rolname",
          acl: "c.relacl",
          where: `c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${relWhere}`,
        }),
      ),
      run(
        probe("SEQUENCE", {
          from: rel,
          obj: relName,
          id: "c.oid",
          fn: "has_sequence_privilege",
          privs: ["USAGE", "SELECT", "UPDATE"],
          owner: "o.rolname",
          acl: "c.relacl",
          where: `c.relkind = 'S' AND ${relWhere}`,
        }),
      ),
      // A column right beyond the table's own can only sit in the column's ACL, so only those columns are probed.
      run(
        probe("COLUMN", {
          from: `${rel} JOIN pg_attribute t ON t.attrelid = c.oid`,
          obj: relName,
          col: "t.attname",
          id: "c.oid, t.attname",
          fn: "has_column_privilege",
          privs: ["SELECT", "INSERT", "UPDATE", "REFERENCES"],
          owner: "o.rolname",
          acl: "t.attacl",
          where: `t.attacl IS NOT NULL AND NOT t.attisdropped AND ${relWhere} AND NOT has_table_privilege(r.rolname, c.oid, p.priv)`,
        }),
      ),
      run(
        probe("FUNCTION", {
          from: `pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace JOIN pg_roles o ON o.oid = f.proowner`,
          obj: `format('%I.%I(%s)', n.nspname, f.proname, pg_get_function_identity_arguments(f.oid))`,
          id: "f.oid",
          fn: "has_function_privilege",
          privs: ["EXECUTE"],
          owner: "o.rolname",
          acl: "coalesce(f.proacl, acldefault('f', f.proowner))",
          where: `f.prokind <> 'a' AND ${ours} AND ${notExtension("pg_proc", "f")} AND (f.prosecdef OR has_function_privilege(r.rolname, f.oid, 'EXECUTE WITH GRANT OPTION'))`,
        }),
      ),
      run(
        probe("SCHEMA", {
          from: "pg_namespace n JOIN pg_roles o ON o.oid = n.nspowner",
          obj: "quote_ident(n.nspname)",
          id: "n.oid",
          fn: "has_schema_privilege",
          privs: ["USAGE", "CREATE"],
          owner: "o.rolname",
          acl: "n.nspacl",
          where: ours,
        }),
      ),
      run(
        probe("DATABASE", {
          from: "pg_database d JOIN pg_roles o ON o.oid = d.datdba",
          obj: "quote_ident(d.datname)",
          id: "d.oid",
          fn: "has_database_privilege",
          privs: ["CREATE", "CONNECT", "TEMPORARY"],
          owner: "o.rolname",
          acl: "d.datacl",
          where: "d.datname = current_database()",
        }),
      ),
    ])
  ).flat();
  const key = (h) => `${h.kind}|${h.obj}|${h.col}|${h.role}|${h.priv}`;
  // The command depends on where the right comes from: ownership, PUBLIC, or a direct grant.
  const fix = (h) => {
    if (h.owner === h.role)
      return `ALTER ${sqlKind(h.kind)} ${h.obj} OWNER TO ${q(me)}`;
    const priv = `${h.go && wanted.has(key(h)) ? "GRANT OPTION FOR " : ""}${h.priv}`;
    const on =
      h.kind === "COLUMN"
        ? ` (${q(h.col)}) ON TABLE ${h.obj}`
        : ` ON ${sqlKind(h.kind)} ${h.obj}`;
    return `REVOKE ${priv}${on} FROM ${new RegExp(`[{,]=[a-zA-Z*]*${ACL_LETTER[h.priv]}`).test(h.acl ?? "") ? "PUBLIC" : q(h.role)}`;
  };
  const tooWide = effective.filter((h) => h.go || !wanted.has(key(h)));
  const revokes = tooWide.map((h) => ({ sql: fix(h), owner: h.owner }));
  // PUBLIC on a SECURITY DEFINER routine does not depend on our roles, so this runs without them too.
  const publicRoutines = await run(`
    SELECT format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS name, o.rolname AS owner
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles o ON o.oid = p.proowner,
      aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.prosecdef AND p.prokind <> 'a' AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
      AND ${ours} AND ${notExtension("pg_proc", "p")}`);
  for (const r of publicRoutines) {
    revokes.push({
      sql: `REVOKE EXECUTE ON ROUTINE ${r.name} FROM PUBLIC`,
      owner: r.owner,
    });
  }
  const owned = await run(`
    SELECT r.rolname AS role FROM pg_shdepend d JOIN pg_roles r ON r.oid = d.refobjid
    WHERE d.refclassid = 'pg_authid'::regclass AND d.deptype = 'o' AND r.rolname IN (${inList(NAMES)})
      AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))`);
  for (const role of new Set(owned.map((o) => o.role))) {
    revokes.push({
      sql: `REASSIGN OWNED BY ${q(role)} TO ${q(me)}`,
      owner: "a superuser",
    });
  }
  const leftDefaults = await readDefaults();
  for (const d of leftDefaults)
    revokes.push({ sql: defaultsSql(d), owner: d.owner });
  const seen = new Set();
  revokes.splice(
    0,
    revokes.length,
    ...revokes.filter((r) => !seen.has(r.sql) && seen.add(r.sql)),
  );
  if (revokes.length > 0) {
    const owners = [...new Set(revokes.map((r) => r.owner))].filter(
      (o) => o !== "a superuser",
    );
    throw new Error(
      `${revokes.length} right(s) are wider than wanted and this user cannot remove them. ${how(
        revokes.map((r) => r.sql),
        `${owners.join(" or ")} or a superuser`,
      )}`,
    );
  }
}
