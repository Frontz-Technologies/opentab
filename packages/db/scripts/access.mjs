// The database roles, their rights and their memberships: the one place that sets them.
// Runs at every db-sync start, after the migrations, so a table added by any migration gets
// its rights here and a restored or hand-edited database is repaired. No GRANT, REVOKE or
// ROLE statement belongs in a migration.
//
// opentab_app: what the web app and the worker run as. Row-level security applies.
// opentab_system: cross-org sweeps only, with the narrow grants listed below.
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
    WHERE p.prokind = 'f' AND ${ours} AND ${notExtension("pg_proc", "p")}`);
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
      await run(`REVOKE ALL ON FUNCTION ${f.name} FROM ${all}`);
  }
  // A SECURITY DEFINER function runs with its owner's rights, so PUBLIC never holds EXECUTE on it.
  for (const f of funcs.filter((x) => x.secdef))
    await run(`REVOKE ALL ON FUNCTION ${f.name} FROM PUBLIC`);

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
          await run(`GRANT EXECUTE ON FUNCTION ${f.name} TO opentab_app`);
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
      (o) => `ALTER ${o.kind} ${full(o)} OWNER TO ${q(me)}`,
    );
    warn(
      `${skipped.length} object(s) belong to another role, so their rights were not set: ${skipped.map((o) => `${o.owner}.${o.relname ?? o.fname}`).join(", ")}. ${how(fixes, "a superuser")}`,
    );
  }

  // 5. Read the real state back and compare it with the wanted one: a right that is wider than
  // wanted stops the deploy, whichever statement left it. A missing right was warned about above.
  const held = await run(`
    SELECT 'TABLE' AS kind, format('%I.%I', n.nspname, c.relname) AS obj, '' AS col, g.rolname AS grantee, a.privilege_type AS priv, o.rolname AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles o ON o.oid = c.relowner,
      aclexplode(c.relacl) a JOIN pg_roles g ON g.oid = a.grantee
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND g.rolname IN (${inList(NAMES)})
    UNION ALL
    SELECT 'SEQUENCE', format('%I.%I', n.nspname, c.relname), '', g.rolname, a.privilege_type, o.rolname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles o ON o.oid = c.relowner,
      aclexplode(c.relacl) a JOIN pg_roles g ON g.oid = a.grantee
    WHERE c.relkind = 'S' AND g.rolname IN (${inList(NAMES)})
    UNION ALL
    SELECT 'COLUMN', format('%I.%I', n.nspname, c.relname), t.attname, g.rolname, a.privilege_type, o.rolname
    FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_roles o ON o.oid = c.relowner, aclexplode(t.attacl) a JOIN pg_roles g ON g.oid = a.grantee
    WHERE g.rolname IN (${inList(NAMES)})
    UNION ALL
    SELECT 'SCHEMA', format('%I', n.nspname), '', g.rolname, a.privilege_type, o.rolname
    FROM pg_namespace n JOIN pg_roles o ON o.oid = n.nspowner, aclexplode(n.nspacl) a JOIN pg_roles g ON g.oid = a.grantee
    WHERE g.rolname IN (${inList(NAMES)})
    UNION ALL
    SELECT 'FUNCTION', format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)), '',
           coalesce(g.rolname, 'PUBLIC'), a.privilege_type, o.rolname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles o ON o.oid = p.proowner,
      aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
    WHERE (g.rolname IN (${inList(NAMES)}) OR (a.grantee = 0 AND p.prosecdef))
      AND ${ours} AND ${notExtension("pg_proc", "p")}`);
  const tooWide = held.filter(
    (h) => !wanted.has(`${h.kind}|${h.obj}|${h.col}|${h.grantee}|${h.priv}`),
  );
  const revokes = tooWide.map((h) => {
    const on =
      h.kind === "COLUMN"
        ? `${h.priv} (${q(h.col)}) ON TABLE ${h.obj}`
        : `${h.priv} ON ${h.kind} ${h.obj}`;
    return {
      sql: `REVOKE ${on} FROM ${h.grantee === "PUBLIC" ? "PUBLIC" : q(h.grantee)}`,
      owner: h.owner,
    };
  });
  const leftDefaults = await readDefaults();
  for (const d of leftDefaults)
    revokes.push({ sql: defaultsSql(d), owner: d.owner });
  if (revokes.length > 0) {
    const owners = [...new Set(revokes.map((r) => r.owner))];
    throw new Error(
      `${revokes.length} right(s) are wider than wanted and this user cannot remove them. ${how(
        revokes.map((r) => r.sql),
        `${owners.join(" or ")} or a superuser`,
      )}`,
    );
  }
}
