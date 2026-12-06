# Self-host OpenTab

Use the root `docker-compose.yml`. It starts PostgreSQL, Redis and the PDF
renderer (Gotenberg), then runs a one-shot `db-sync` to apply the schema. The web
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
  an authorised sender. Port 587 is typical for STARTTLS, and port 465 uses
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
docker compose exec web pnpm exec tsx scripts/create-beta-user.ts owner@example.com "First Owner"
```

Use an inbox you control. The command creates a workspace with that user as
owner and requests a password-reset email. Check that the link starts with
`APP_URL`, follow it to set a password, and sign in. To verify future delivery,
request another link from **Forgot password** and check the same inbox. If the
owner already exists, retry from **Forgot password** rather than creating a
second user. Check the web logs if the SMTP relay does not deliver the message.
When no SMTP host is configured, reset URLs are written to the process logs
instead; treat those URLs as passwords.

Before putting the stack into use, create a sample invoice and open its PDF, then
upload a receipt. Recreate `web` and confirm the receipt still opens from S3.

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

Set `APP_URL=https://books.example.com` in `.env`, then run
`docker compose up -d --wait` to apply the change. Browser auth requests use the
browser's origin; OpenTab uses `APP_URL` for password-reset links and to set
Secure session cookies. From another device, verify that the HTTPS site opens
and signing in works, and that the raw app port on the host's network address
cannot be reached.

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

## Upgrade and rollback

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
   If `db-sync` refuses a schema change, inspect its logs before retrying. Do
   not force a destructive schema change to roll back. Restore the pre-upgrade
   backup into a **fresh** instance using the earlier image and original keys,
   verify it, and switch the proxy when ready. Changes after the backup will
   be absent from that instance. Keep the upgraded volumes for diagnosis.

`docker compose down` stops and removes the containers but leaves named volumes
in place. Do not use `down -v` to upgrade or roll back.

## Nightly database backup and restore

1. On a trusted machine, run `age-keygen -o opentab-backup.agekey`. Store the
   private identity offline. Set only the printed `age1…` public recipient in
   `BACKUP_AGE_PUBLIC_KEY`. Fill in the `BACKUP_S3_*` group for a private,
   separate S3 bucket that accepts path-style requests.
2. Apply the configuration and confirm the worker logs register the nightly
   job at `00:00 UTC`. After its first run, verify the `backup uploaded` log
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
