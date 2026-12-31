# Self-host OpenTab

Use the root `docker-compose.yml`. It starts PostgreSQL, Redis and the PDF
renderer (Gotenberg), then runs a one-shot `db-sync` to apply the database
migrations. The web
service and background worker use the same OpenTab image.

## Configure the stack

Use a Linux host with Docker Engine 28 or newer, the Compose plugin, and enough
space for the PostgreSQL and Redis volumes. Have a private S3-compatible uploads
bucket and an authenticated SMTP relay ready. The examples below use a POSIX
shell and run from the root of a checkout.

```sh
umask 077
cp docker/.env.sample .env
```

In `.env`:

- Set `OPENTAB_IMAGE` to the image for this checkout's release and your host
  architecture. Use a digest (`ghcr.io/frontz-technologies/opentab@sha256:…`)
  so all three services run the same immutable build. Keep the corresponding
  Compose file and env sample with the image reference.
- Leave `APP_URL=http://127.0.0.1:3000` for access from the Docker host. If you
  change `OPENTAB_PORT` for local use, change the port in `APP_URL` as well. For
  network access set `APP_URL` to the final HTTPS origin, without a path, before
  provisioning users. See [HTTPS access](#https-access).
- Generate `POSTGRES_PASSWORD` with `openssl rand -hex 32` and
  `BETTER_AUTH_SECRET` with `openssl rand -base64 48`. Run
  `openssl rand -hex 32` twice more to generate independent `ENCRYPTION_KEY`
  and `AI_ENCRYPTION_KEY` values. Keep both credential keys in a separate
  secret store so you can decrypt stored credentials after a database restore.
- Configure all required `S3_*` values for your uploads bucket. The bucket must
  already exist and the credentials must allow reading, writing, listing and
  deleting the app's objects. Choose `S3_FORCE_PATH_STYLE` for your provider.
- Fill in `EMAIL_SMTP_*` and `EMAIL_FROM_ADDRESS` with the relay credentials and
  an authorised sender. `EMAIL_SMTP_USER` and `EMAIL_SMTP_PASSWORD` are required
  whenever `EMAIL_SMTP_HOST` is set: without them no email is sent, and the
  command that creates the first owner stops with an error. Port 587 is typical for STARTTLS, and port 465 uses
  implicit TLS. Leave `PUBLIC_REGISTRATION=off` unless anyone with access
  to the site should be able to create a new workspace.

Protect `.env` and keep it out of version control. Single-quote values in it if
they contain literal `$` characters to prevent Compose interpolation.

If a suitable public image is unavailable, you can build one from this checkout:

```sh
image="opentab-local:$(git rev-parse --short HEAD)"
docker build -f apps/web/Dockerfile -t "$image" .
```

Put that exact tag in `OPENTAB_IMAGE` and set `OPENTAB_PULL_POLICY=never` on the
same host. The database, Redis and PDF images are still pulled from their
registries. Use a clean checkout at the release commit so this tag identifies
what you built.

## First boot and first owner

```sh
docker compose config --quiet
docker compose up -d --wait
docker compose ps -a
docker compose logs db-sync worker
```

`db-sync` should exit with code 0, `web` should be healthy, and the worker logs
should report `worker ready` and the scheduled cleanup and exchange-rate jobs.
For local access, open the exact origin in `APP_URL`. You can probe the app on
the Docker host with `curl --fail http://127.0.0.1:3000/api/healthz` (adjust the
port if needed).

With registration off, the login page does not offer a signup link and
`/register` and the public email signup endpoint return 404. Provision the first
owner from the Docker host:

```sh
docker compose exec web pnpm exec tsx --conditions=react-server scripts/create-beta-user.ts owner@example.com "First Owner" DK DKK
```

The last two arguments are the country of the business and the currency of its
books. Both are chosen; the currency is not derived from the country.

Use an inbox you control. The command creates a workspace with that user as
owner and requests a password-reset email. Check that the link starts with
`APP_URL`, follow it to set a password, and sign in. The command reports that
the reset was requested, not that the email arrived. To verify future delivery,
request another link from **Forgot password** and check the same inbox. If the
owner already exists, retry from **Forgot password** rather than creating a
second user. Check the web logs if the SMTP relay does not deliver the message.
When no SMTP host is configured, reset URLs are written to the process logs
instead; treat those URLs as passwords.

Before putting the stack into use, create a sample invoice and open its PDF, then
upload a receipt. Recreate `web` and confirm the receipt still opens from S3.

## Optional: a separate login for the worker sweeps

By default the worker sweeps run on `DATABASE_URL`. To give them their own login,
create it after the first boot (the `opentab_system` role it joins comes from the
migrations, so it does not exist before). The login needs `BYPASSRLS` itself;
membership does not pass it on. The `opentab_system` role has narrow grants on
purpose. Run as a superuser, from the Docker host:

```sh
docker compose exec db sh -ec 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

At the `psql` prompt, paste this statement with your own password (it stays out
of the shell history), then type `\q`:

```sql
CREATE ROLE opentab_worker LOGIN PASSWORD '<password>' NOSUPERUSER BYPASSRLS IN ROLE opentab_system;
```

Set `SYSTEM_DATABASE_URL=postgres://opentab_worker:<password>@db:5432/<POSTGRES_DB>`
in `.env` (use a password without URL-special characters, such as
`openssl rand -hex 32`), then recreate the worker:

```sh
docker compose up -d worker
```

## Database roles

The `db-sync` container (the one-shot `pnpm db:migrate` run) applies the migrations first, then runs
`packages/db/scripts/access.mjs` at every start. It needs PostgreSQL 16 or newer and stops with a
message on an older server. The script creates the roles `opentab_app` (web and worker, row-level
security applies), `opentab_system` (cross-org sweeps, `BYPASSRLS`) and `opentab_backup` (read-only,
for backups, `BYPASSRLS`) when missing, resets their flags (`NOSUPERUSER`, `NOCREATEROLE`,
`NOCREATEDB`, `NOREPLICATION`, and `BYPASSRLS` for `opentab_system` and `opentab_backup` only),
grants the rights listed in the script, removes the rights it does not list (from the roles and from
PUBLIC), removes memberships they must not have (they are members of nothing, for example not of each
other or of `pg_read_all_data`; only `opentab_system` is a member of `opentab_backup`, with `SET`
only, so nobody else can switch to it) and drops default privileges that name them.
Logins that are members of `opentab_app` or `opentab_system`, such as the optional worker login, are
left alone. Never make one login a member of both roles.

The web app and the worker run every tenant scope as `opentab_app` (`SET ROLE` inside the transaction), so the login they use
must be allowed to switch to it. `db-sync` grants its own user `opentab_app` `WITH INHERIT FALSE, SET TRUE` when that user is not
a superuser, and keeps exactly that one self-grant at every run (other self-grants of the three roles are removed). A login
that is not the `db-sync` user needs the grant from a superuser: `GRANT opentab_app TO "<login>" WITH INHERIT FALSE, SET TRUE;`.
A login that may not switch still works as itself, and logs one warning with that SQL.

Scope: the two schemas `public` and `drizzle` and the database itself, and drift or mistakes there
(a restored database, a hand-run `GRANT`, a table owned by the wrong role). Another application's
schema, an extension's schema or objects, and a superuser who hands out rights on purpose are not
looked at, changed or warned about, except that `opentab_backup` is given read rights there, and `db-sync`
warns with the SQL about any table it cannot read (see "Which login backups use" in `docs/backup-restore.md`). `CONNECT` and `TEMPORARY` on the database and `USAGE` on schema
`public` may come from PUBLIC; `CREATE` may not.

`db-sync` removes PUBLIC rights in these two schemas (for example `SELECT` on a table) and logs one
line for each, with the `GRANT` to give your own reporting login instead. A plain function keeps
PostgreSQL's default `EXECUTE` for PUBLIC; only `SECURITY DEFINER` functions lose it.

New tables get their rights at the next `db-sync`, so migrations contain no `GRANT`.

A query on an organisation table made by a login that obeys the policies, outside an organisation, fails with `invalid input syntax for type uuid` (22P02) or `unrecognized configuration parameter "app.org_id"` (42704). It means code ran a query without an organisation scope. If the login should have skipped the policies (the `opentab_worker` login or a backup login), check that it has `BYPASSRLS`: `SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = current_user`.

### Managed database whose owner is not a superuser

`db-sync` still starts and prints warnings that contain the exact SQL. A superuser runs that SQL once,
then `docker compose run --rm db-sync` runs again. A user with `CREATEROLE` can create `opentab_app`;
`opentab_system` needs `BYPASSRLS`, so a superuser creates it:

```sql
CREATE ROLE opentab_system NOLOGIN NOSUPERUSER BYPASSRLS;
CREATE ROLE opentab_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE opentab_backup NOLOGIN NOSUPERUSER BYPASSRLS;
```

Backups switch to `opentab_backup` from the worker's login, and only a member of `opentab_system` (or a
superuser) may do that. `db-sync` judges the login backups will use: none when `BACKUP_DATABASE_URL` is
set, else the user of `SYSTEM_DATABASE_URL`, else its own user. When that login may not switch (for
example a `CREATEROLE` owner, or an owner without `CREATEROLE`, where the roles do not exist yet),
`db-sync` succeeds and prints one warning, `backups will fail with "permission denied to set role"`, with
every statement needed in the order that works: the missing roles, the membership of `opentab_system`
in `opentab_backup`, and a login `opentab_worker` in `opentab_system`. A superuser runs them once, with a
password in place of `<password>`; then set `SYSTEM_DATABASE_URL=postgres://opentab_worker:<password>@<host>:5432/<database>`
(or set `BACKUP_DATABASE_URL` to a login that can read every table) and run `db-sync` again. The warning is
gone from then on.

A `CREATEROLE` owner creates `opentab_app` itself and `db-sync` gives it the switch; if the owner has no `CREATEROLE`
and the role is missing, a superuser runs `CREATE ROLE opentab_app NOLOGIN NOSUPERUSER NOBYPASSRLS;`, then
`db-sync` runs (it gives the role its table rights), then a superuser runs
`GRANT opentab_app TO "<owner>" WITH INHERIT FALSE, SET TRUE;`. The scope warning prints this order. The
`GRANT` comes last: a scope that switches to `opentab_app` before `db-sync` ran fails with 42501.

### When db-sync exits 1

`db-sync` first repairs what its user may repair, then compares the database with the list once more.
It exits 1 when something is left, and prints one line per problem and, for each user who can fix it, the
SQL to run (a line `Run as <user>:` and the statements below it, one per line). That user runs the SQL, then `db-sync` runs again. The cases:

- a role of ours is a member of another role, or has the wrong flags (for example a superuser);
- a role of ours or PUBLIC holds a right that is not listed, on a table, column, sequence, function,
  schema or the database. A right granted by a third role is removed by that role, so the SQL starts
  with `SET ROLE` for it and ends with `RESET ROLE`;
- a listed right is missing on an object whose owner this user can act for, and it could not grant it
  (a table that belongs to another role this user cannot act for only gives a warning with the
  owner's `GRANT`);
- one of our roles owns an object: `REASSIGN OWNED BY` moves everything it owns to the user that runs
  `db-sync`;
- default privileges of another role name one of our roles.

If `db-sync` had to create a role in the same run, the SQL starts with that `CREATE ROLE`, because
the failed run is rolled back.

## HTTPS access

For access from another device, run an HTTPS reverse proxy directly on the same
host. Keep the raw web port on `127.0.0.1`. For example, point the DNS name
`books.example.com` at the host, allow ports 80 and 443 to reach Caddy, and
configure its Caddyfile:

```caddyfile
books.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Set `APP_URL=https://books.example.com` and `TRUSTED_PROXIES=127.0.0.1` in
`.env` (without it, every visitor shares one sign-in rate limit), then run
`docker compose up -d --wait` to apply the change. Browser auth requests use the
browser's origin; OpenTab uses `APP_URL` for password-reset links and to set
Secure session cookies. From another device, verify that the HTTPS site opens
and signing in works, and that the raw app port on the host's network address
cannot be reached.

## Optional: sending documents to a tax system

Sending invoices and credit notes to a tax system (for example myDATA in
Greece) is off by default. Sending a document in OpenTab then sets its status
and number, you can download its PDF, and nothing goes to the tax system.
OpenTab sends no e-mail when you send a document. Documents that are waiting,
failed or due for a retry are not sent. A document myDATA already confirmed can
only be cancelled at myDATA while sending is off. Importing from myDATA and the
myDATA settings work as usual.

To turn sending on, set `EINVOICING_DIRECT_SUBMISSION=on` in `.env` (`true` and
`1` also work) and restart the stack. Unset, empty and any other value mean off.
Whether you may send documents to a tax system this way is for you to check
before you turn it on.

## Optional error monitoring

To send events to an existing Sentry-compatible project, set `SENTRY_DSN` and
recreate the app and worker with `docker compose up -d --wait`.

For bundled GlitchTip, first start PostgreSQL and create the monitoring database
once:

```sh
docker compose up -d --wait db
docker compose exec db sh -ec 'createdb -U "$POSTGRES_USER" glitchtip'
```

Set `GLITCHTIP_SECRET_KEY` (generate with `openssl rand -base64 48`) and
`GLITCHTIP_URL` to its own origin. Its host port also binds to loopback
(`GLITCHTIP_PORT`, default `8000`); use a separate HTTPS proxy site for network
access. It uses the configured app SMTP settings by default, or accepts an
explicit `GLITCHTIP_EMAIL_URL`. Use
`docker compose --profile monitoring up -d --wait` and follow
[GlitchTip's installation guide](https://glitchtip.com/documentation/install/)
to set up its account and project. Put the resulting DSN in `.env` and rerun
the same command. Include `--profile monitoring` whenever managing this full
stack. The OpenTab database restore below does not include GlitchTip's database.

To also send app log lines to the Logs tab, set `LOG_FORWARD_LEVEL` to `info`,
`warn` or `error` (default `off`). Only allow-listed fields leave the host, and
stdout is unchanged. On stop, once running jobs finish, the worker waits up to
about 2 seconds to send pending lines, and gives up if the sink is down. The
web app finishes in-flight requests, then sends pending lines (about 2
seconds at most), then exits.
The containers run node directly, so `docker stop` reaches them. The worker gets
60 seconds to stop before Docker kills it.

## If you run the previous Compose file

Check these before pulling this release over a stack started from the earlier
root `docker-compose.yml`:

- The web port now binds to `127.0.0.1` only. `OPENTAB_PORT` (default `3000`)
  is new. Reach the app through an HTTPS proxy on the host, see
  [HTTPS access](#https-access).
- The stack refuses to start unless these are set: `APP_URL`,
  `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `AI_ENCRYPTION_KEY`,
  `POSTGRES_PASSWORD`, and the five `S3_*` values (`S3_REGION`, `S3_BUCKET`,
  `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`).
- The file no longer sets `NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_URL` or
  `EMAIL_DRIVER`. The app reads `APP_URL` at run time; email uses SMTP.
- GlitchTip runs only with `--profile monitoring`, and its port is published on
  `127.0.0.1:8000`. After the upgrade, remove the old container, which the new
  file no longer manages: `docker compose rm -sf glitchtip`.
- `db-sync` applies the committed migrations in one transaction. A migration
  that fails leaves the schema as it was and the stack does not start. A
  database first created by the old `db:push` setup has no migration history:
  `db-sync` refuses it: it logs that objects "already exist" and exits with an error. A database made by the
  earlier migrations is refused the same way: see
  [Reset to the squashed schema](#reset-to-the-squashed-schema).
- `OPENTAB_PULL_POLICY` is new (default `always`).
- The old production files in `docker/` are gone (`Dockerfile`,
  `docker-compose.yml`, `entrypoint.sh`, `Caddyfile`). Use the root
  `docker-compose.yml` and `docker/.env.sample`.

## Upgrade and rollback

Stop `web` and `worker` for the upgrade, or expect a short pause: the policy migrations take locks on about 29
tables, and a save that runs during them may be refused.

Proposals from the assistant or an MCP client are deleted 30 days after the user decides or they expire (daily clean-up). A contact deleted in between can stay in a proposal for up to 30 days.

1. Read the release notes and keep the current Compose files, image digest and
   configuration. Arrange a maintenance window, stop `web` and `worker`, and
   take a fresh database backup before the new schema is applied. Save the
   corresponding uploads recovery point separately.

   ```sh
   umask 077
   docker compose stop web worker
   docker compose exec -T db sh -ec \
     'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > /secure/pre-upgrade.dump
   ```

   Check that the dump succeeded before upgrading. Keep it on encrypted
   storage; if copying it off the host, encrypt it with your backup recipient
   first.

2. Check out the matching release and change `OPENTAB_IMAGE` to its digest.
   If switching back from a local build to a published image, reset
   `OPENTAB_PULL_POLICY=always`.
   Run `docker compose config --quiet` and `docker compose up -d --wait`.
   Check `docker compose ps -a` and `docker compose logs db-sync worker`.
   Check sign-in, a known invoice and its PDF, and an existing receipt.
3. If the database is still compatible with the previous release, restore the
   previous Compose files and image digest, then run `docker compose up -d --wait`.
   If `db-sync` fails, inspect its logs before retrying: the failing migration
   is rolled back and the schema is as it was. If a migration already applied
   changed the schema, the earlier image cannot run on it: restore the pre-upgrade
   backup into a **fresh** instance using the earlier image and original keys,
   verify it, and switch the proxy when ready. Changes after the backup will
   be absent from that instance. Keep the upgraded volumes for diagnosis.

**Demo login.** `DEMO_SAMPLE_DATA_ENABLED` is now read from `.env` at runtime
(`docker/.env.sample` lists it as `false`). A `NEXT_PUBLIC_` copy of it from an
earlier release is ignored. If you set it to `true`, the login page opens a public demo that anyone can enter without a
password. Keep it `false` on a real deployment.

`docker compose down` stops and removes the containers but leaves named volumes
in place. Do not use `down -v` to upgrade or roll back; the one exception is step 2 of
the one-time reset below.

## Reset to the squashed schema

The migration history was squashed into one baseline (the schema with its row-level
security policies, the expense groups, then the runtime roles). A database created by the earlier migrations cannot take it:
`db-sync` logs that objects "already exist", exits with an error, rolls back and the stack does
not start. The old schema stays as it was, so nothing is half applied, but the
database has to be reset once. Data in it is not carried over.

1. Back up first: run the nightly backup now (see
   [Nightly database backup and restore](#nightly-database-backup-and-restore))
   and write down manual entries that are not in myDATA or the mailbox.
2. Stop the stack and remove its volumes:

   ```sh
   docker compose down -v
   ```

   This clears `db-data` and `redis-data`. Uploads live in the S3 bucket, so
   empty the `S3_BUCKET` bucket too: its files belong to rows that no longer
   exist.

3. Start again with `docker compose up -d --wait`. `db-sync` applies the
   baseline to the empty database; check `docker compose logs db-sync`.
4. Create the owner again (see [First boot and first owner](#first-boot-and-first-owner)),
   then enter the company settings, the myDATA credentials, the mailbox and the
   AI key again. The stored secrets lived in the database. `ENCRYPTION_KEY` and
   `AI_ENCRYPTION_KEY` stay as they are.
5. Start the myDATA sync from your start date, read the mailbox folder again
   and enter the manual entries you noted.

For the dev stack, run `docker compose -f docker/docker-compose.dev.yml down -v`
and then `up --build`: the dev entrypoint runs `pnpm db:migrate` on the empty database.
Rebuild the image, because one built from an older checkout still runs the removed
`db:push` and exits.

## Nightly database backup and restore

1. On a trusted machine, run `age-keygen -o opentab-backup.agekey`. Store the
   private identity offline. Set only the printed `age1…` public recipient in
   `BACKUP_AGE_PUBLIC_KEY`. Fill in the `BACKUP_S3_*` group for a private,
   separate S3 bucket that accepts path-style requests.
2. Apply the configuration and confirm the worker logs register the nightly
   job at `00:00 UTC`. To take the first backup by hand instead of waiting, run
   `docker compose exec worker pnpm exec tsx scripts/backup-now.ts`. After a run,
   verify the `backup uploaded` log
   and download the corresponding `db/<UTC timestamp>.dump.age` object. Keep
   the original image digest, `ENCRYPTION_KEY`, and `AI_ENCRYPTION_KEY`
   available separately from the archive and age identity.
3. For a drill, use a fresh checkout of the matching release and a separate
   Compose project, e.g. `opentab-recovery`. Configure a free loopback port and
   matching `APP_URL`, a disposable uploads bucket and test SMTP settings.
   Leave `BACKUP_AGE_PUBLIC_KEY` empty in a drill. Use the original application
   encryption keys and use the original `BETTER_AUTH_SECRET` if you need to
   preserve existing sessions.
4. Download the encrypted archive into a private directory on a machine that
   has the age identity available. Use a new destination file on encrypted
   storage:

   ```sh
   umask 077
   age --decrypt -i /secure/opentab-backup.agekey -o /secure/opentab.dump /secure/opentab.dump.age
   ```

   Stop if `age` reports an error. For a drill, also try a wrong identity or a
   corrupt copy and confirm it fails before using the good archive. Only after
   successful decryption, start PostgreSQL alone and restore the archive into
   the empty database created for the new project:

   ```sh
   docker compose -p opentab-recovery up -d --wait db
   docker compose -p opentab-recovery exec -T db sh -ec \
     'pg_restore --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
     < /secure/opentab.dump
   ```

   If restore fails, leave the app stopped. Check the error and retry against
   an empty database. Once restore succeeds, run
   `docker compose -p opentab-recovery up -d --wait` and check `db-sync` and
   the worker logs. Sign in as an existing owner and open a known invoice.
   In a drill with sandbox credentials, use the country integration's
   connection test and run AI receipt extraction on a sample file. Leave
   `OPENROUTER_API_KEY` unset so extraction uses the restored key. The
   settings pages can show that a credential exists even if it cannot be
   decrypted. Keep keys out of the drill output and remove the decrypted dump
   once done.

The nightly archive contains the OpenTab database only. To also protect
uploads, with retention and a restore drill, set up the combined backup runner in
[backup and restore](backup-restore.md); it replaces the steps above for
restores of those recovery points.

## Move from the legacy Docker stack

**Check first.** Older installs created their database with `db:push`, so it
has no migration history. `db-sync` in this stack refuses a restore of such a
dump (`already exists`) and the web and worker services never start. Do not
move a push-created database: start the new stack on an empty database, as in
[Reset to the squashed schema](#reset-to-the-squashed-schema), and enter the
data again. A dump taken after the reset restores normally.

Keep the old checkout, its configuration, and all its volumes. Set up the new
checkout under a different Compose project name (for example
`docker compose -p opentab-v2 …`) and use a free loopback port. Stop writes
on the old stack before taking the final dump and copying uploads. From the
**old checkout**, use its original project name and configuration:

```sh
umask 077
docker compose -f docker/docker-compose.yml --env-file docker/.env stop app caddy
docker compose -f docker/docker-compose.yml --env-file docker/.env exec -T postgres sh -ec \
  'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > /secure/legacy.dump
```

Use the original credential keys in the new instance. Restore `legacy.dump`
using the fresh-database steps above (it is already a decrypted custom-format
archive). Use the existing S3 bucket if the old deployment used S3. If it used
local uploads, copy them before removing the old app container. Check
`UPLOADS_DIR` in the old configuration; if unset, inspect the `uploads`
directory under the app's working directory in the container. Copy from the
volume or use `docker cp` from the stopped container, then upload the files
to S3 with their relative paths as object keys. Do not switch traffic until
sign-in, invoices and existing receipts work. Keep the old stack stopped and
its volumes intact until you no longer need it for rollback.
