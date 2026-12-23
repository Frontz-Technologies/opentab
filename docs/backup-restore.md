# Backup and restore

The regular OpenTab worker can still write an age-encrypted PostgreSQL dump to
the configured `BACKUP_S3_*` bucket. That dump does not contain uploads. The
optional combined backup worker uses the same nightly job and stores an
age-encrypted dump and its referenced uploads in one encrypted, off-site
Restic recovery point. It also checks each staged attachment against the
database being dumped, including its recorded SHA-256 when available.

In both modes a dump counts only when `pg_dump` and `age` both exit 0. If one
fails, the upload is aborted and no object is stored, so a bucket never holds a
cut-off file that looks like a backup.

Files written before this fix can still be cut off. Check one by reading it
through the restore tool: `set -o pipefail; age -d -i identity.txt db/<file>.dump.age | pg_restore -f /dev/null`.
Any error printed means the file is bad.
Listing with `pg_restore -l` is not enough, because the table of contents sits
at the start of the dump. Also add a lifecycle rule on the bucket that deletes
incomplete multipart uploads after one day, so an upload that was cut by a crash
leaves no hidden parts.

## Which login backups use

- A standard Docker Compose install needs no new setting. The worker uses its system login (`SYSTEM_DATABASE_URL`, or `DATABASE_URL` when that is empty) and `pg_dump` switches to the role `opentab_backup` with `--role`. The role reads every table and sequence and writes nothing. `db-sync` creates it and repairs its rights at every start. The login must be a member of `opentab_system` or a superuser (the standard install is the superuser). If `db-sync` warns `backups will fail with "permission denied to set role"`, as on a managed database whose owner is not a superuser, run the SQL it prints (as a superuser, once), set `SYSTEM_DATABASE_URL` as it says or set `BACKUP_DATABASE_URL`, and run `db-sync` again; it judges the login that backups use, so the warning is gone after that. The warning has every statement, so nothing else is needed ("Managed database whose owner is not a superuser" in `docs/self-hosting.md`).
- `BACKUP_DATABASE_URL`, when set, is used as it is, with no role switch. Nothing checks that it points at the database the app uses, because the separate runner has no `DATABASE_URL` to compare with: a stale URL that points at another readable database gives a backup that succeeds and holds the wrong data. Change it with care, and after any change run the restore drill ("On-demand restore drill") and look at the restored data. Use it on an external database where the role cannot be created (set it to the owner login, which can read its own tables), and on the separate combined runner, which then needs no `DATABASE_URL`.
- On the combined runner, a superuser gives the role a login. Paste this at the `psql` prompt so it stays out of the shell history:

  ```sql
  ALTER ROLE opentab_backup LOGIN PASSWORD '<password>';
  ```

  Use a password without URL-special characters, for example from `openssl rand -hex 32`, and set `BACKUP_DATABASE_URL=postgres://opentab_backup:<password>@<host>:5432/<db>`. `db-sync` never clears that login.

- If the login cannot read a table, or the role lost `BYPASSRLS`, the backup fails and publishes no file. Run `docker compose run --rm db-sync` to repair it. `db-sync` names the tables the role cannot read in its log (`docker compose logs db-sync`).
- A backup still running after 4 hours is stopped and the job fails with no file: `pg_dump` and `age` are killed and the S3 upload is aborted. This covers a `pg_dump` that is stuck but alive and an S3 server that takes the data and never answers. In combined mode the limit covers `pg_dump` and `age` only; `restic` and `rclone` have no limit of ours.
- A runner that used `DATABASE_URL` with its own read-only login must move that login to `BACKUP_DATABASE_URL`, otherwise its backup fails with a role error.

## Set up the combined worker

1. Prepare a dedicated off-site S3-compatible Restic repository per deployment.
   The backup worker needs repository write and delete permissions for
   retention. Use separate credentials for the repository and the source
   uploads. Use a private, authenticated link to the source PostgreSQL and
   Redis services; do not expose them publicly. The backup login is described in
   "Which login backups use".
2. Generate an age identity on a recovery workstation. Save the private
   identity in the operator's recovery vault, off the app server and the
   backup runner. Give the runner only the public recipient
   (`BACKUP_AGE_PUBLIC_KEY`). Keep separate recovery copies of the original
   `ENCRYPTION_KEY` and `AI_ENCRYPTION_KEY` in the vault, outside the repository.
   These keys are needed by the recovered app to decrypt stored credentials.
3. Use a separate trusted machine for the backup runner. Set its configuration
   from `docker/.env.backup.example` and materialize the Restic password as a
   protected runtime file on **that runner only** using your secret manager.
   Keep a separately recoverable copy of the password in the vault. The
   password is needed for unattended writes; it does not belong on the app
   host. Provide private, encrypted scratch space large enough to hold the
   referenced uploads and the encrypted dump. A crash or forced termination
   can leave scratch data behind, so include this directory in host cleanup.
4. For filesystem deployments, set `BACKUP_UPLOADS_SOURCE` to the read-only
   export of the app's uploads volume. For S3, set the source `S3_*` variables
   instead; the runner uses rclone to copy the referenced objects. In both
   modes the backup excludes temporary uploads and unrelated files, including
   env files. Set `BACKUP_SET` to a stable deployment identifier.
5. Build and initialize the dedicated runner from this checkout:

   ```sh
   docker compose --env-file docker/.env.backup -f docker/docker-compose.backup.yml build
   docker compose --env-file docker/.env.backup -f docker/docker-compose.backup.yml run --rm backup restic init
   ```

   Run `restic init` only for a new repository. Verify PostgreSQL and Redis
   authentication from the runner before switching consumers. With the new runner ready,
   configure the **regular app worker** with `BACKUP_MODE=disabled` and
   recreate it. Then start the dedicated runner. Only that runner should consume
   the existing backup queue.

   ```sh
   docker compose --env-file docker/.env.backup -f docker/docker-compose.backup.yml up -d
   docker compose --env-file docker/.env.backup -f docker/docker-compose.backup.yml exec backup \
     pnpm exec tsx scripts/backup-now.ts
   ```

   The nightly job keeps its existing schedule. The manual command waits for
   that same worker and fails if the job fails. Check worker error logs and
   configure alerts on backup job failures and stale recovery points. If
   error reporting is configured, job failures also reach it.

## Retention

After a complete combined backup, the worker keeps 30 daily, 12 monthly, and
7 yearly recovery points for its deployment and prunes unreferenced data.
On a regular schedule this leaves at least five elapsed years of recovery
history after the repository has aged that long. This is snapshot retention;
it does not replace a policy for retaining individual financial records.

Preview the policy with the repository configuration loaded:

```sh
pnpm exec tsx scripts/backup-recovery.ts retention-preview
```

Only recovery points marked complete are offered for restore. A failed
snapshot can leave a pending point; review pending points separately before
removing any. The combined worker does not create separate `db/` objects.
Existing standalone age objects are untouched. For database-only installs,
configure a lifecycle policy for the `db/` prefix only after establishing your
required retention; do not apply a blanket lifecycle policy to the Restic
repository or its objects.

## Restore to a fresh instance

1. Keep the recovered web and worker stopped. Prepare a PostgreSQL server
   that can accept a **new** database, and create an empty uploads directory
   or an empty S3 bucket. Use an isolated recovery environment; never point
   these commands at an active app or uploads destination.
2. On the recovery workstation, run the backup-runner image (or run from
   `apps/web` with the same tools installed). Load `RESTIC_REPOSITORY`,
   `RESTIC_PASSWORD_FILE`, repository credentials, and the same `BACKUP_SET`.
   Mount the age identity file read-only and set `BACKUP_AGE_IDENTITY_FILE`
   to its path. Use private scratch storage; the database is temporarily
   decrypted there.
3. Set `BACKUP_RESTORE_DATABASE_URL` to the recovery PostgreSQL URL including
   the **new** database name. The account must be able to create that database.
   Set exactly one uploads destination: `BACKUP_RESTORE_UPLOADS_DIR`, or
   `BACKUP_RESTORE_S3_BUCKET` with destination credentials and endpoint in
   `S3_*`. The command refuses an existing database or nonempty uploads
   destination. Reserve the destination for this operation.

   ```sh
   pnpm exec tsx scripts/backup-recovery.ts restore
   ```

   The command defaults to the latest completed point. To use a particular
   completed point, append its full `id` from `restic snapshots --json`.
   A failed restore does not fall back to another point. If a failure leaves
   an incomplete destination, keep it offline and use new empty resources for
   the retry.

   For example, on a recovery workstation with a fresh filesystem uploads
   directory, put the repository and destination settings in a protected
   `recovery.env` file outside the checkout. Mount the secret and scratch paths explicitly:

   ```sh
   docker run --rm --env-file recovery.env \
     -e RESTIC_PASSWORD_FILE=/run/secrets/restic_password \
     -e BACKUP_AGE_IDENTITY_FILE=/run/secrets/age_identity \
     -e BACKUP_RESTORE_UPLOADS_DIR=/recovered-uploads \
     -v "$RESTIC_PASSWORD_SOURCE:/run/secrets/restic_password:ro" \
     -v "$AGE_IDENTITY_SOURCE:/run/secrets/age_identity:ro" \
     -v "$RECOVERY_SCRATCH:/tmp" \
     -v "$RECOVERED_UPLOADS:/recovered-uploads" \
     opentab-backup-runner pnpm exec tsx scripts/backup-recovery.ts restore
   ```

   These shell variables point to absolute paths on the recovery workstation.
   For S3, replace the uploads mount and `BACKUP_RESTORE_UPLOADS_DIR` with the
   recovery bucket and destination `S3_*` settings. Use a PostgreSQL connection
   that owns the restored objects or grant the app account access before startup.

4. Set the recovered app's `DATABASE_URL` and uploads configuration to the
   restored destinations. Re-inject the original `ENCRYPTION_KEY` and
   `AI_ENCRYPTION_KEY` from the vault. Start the compatible app image and verify
   sign-in, a recent invoice, attachment downloads, and the ability to use
   saved integration credentials before moving traffic.

## On-demand restore drill

Use the same recovery inputs but point `BACKUP_RESTORE_DATABASE_URL` at a
disposable recovery PostgreSQL server. The drill creates and removes a unique
database on that server; it verifies the restored attachments in scratch
without writing to an uploads destination.

```sh
pnpm exec tsx scripts/backup-recovery.ts drill
```

It reads the latest invoice and compares attachment rows against verified
files. Missing recovery points, corrupt archives/attachments, and a database
without an invoice all fail with a nonzero exit. A new empty install can
still be backed up and restored, but the drill will flag that it has no
invoice with which to prove recovery.

To exercise both backends with synthetic records:

```sh
docker compose -f docker/docker-compose.backup-test.yml run --build --rm test
docker compose -f docker/docker-compose.backup-test.yml down --volumes
```

The second command removes only this disposable test project's resources.

The CI job "Production stack backup and restore" (same workflow) runs the root `docker-compose.yml` with `scripts/backup-qa/stack.sh`: it backs up, restores into a second project, and compares row counts and rights.

A developer machine usually lacks `restic`, `age` and `rclone`, so it cannot run a full backup or restore. The CI job "Filesystem and S3 backup recovery" (`.github/workflows/backup-recovery.yml`) runs the compose command above and is the end-to-end check for changes under `apps/web/lib/jobs/backup/` or `packages/db/`. Locally, run the manifest and file-reference SQL from `apps/web/lib/jobs/backup/combined.ts` and `recovery.ts` directly against a disposable PostgreSQL database.
