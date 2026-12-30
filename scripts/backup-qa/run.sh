#!/bin/sh
set -eu
umask 077
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

pnpm --filter @opentab/db db:migrate
# The workers below have only the backup role's own login: no DATABASE_URL, no owner login.
backup_login_password=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "ALTER ROLE opentab_backup LOGIN PASSWORD '$backup_login_password'"
export BACKUP_DATABASE_URL
BACKUP_DATABASE_URL=$(printf %s "$DATABASE_URL" | sed "s#//[^@]*@#//opentab_backup:$backup_login_password@#")
age-keygen -o "$scratch/identity" >/dev/null 2>&1
age-keygen -o "$scratch/wrong-identity" >/dev/null 2>&1
export BACKUP_AGE_PUBLIC_KEY
BACKUP_AGE_PUBLIC_KEY=$(age-keygen -y "$scratch/identity")
export RESTIC_PASSWORD_FILE="$scratch/restic-password"
printf 'disposable repository password\n' >"$RESTIC_PASSWORD_FILE"
export UPLOADS_DIR="$scratch/source"
attachment=$(pnpm exec tsx --conditions=react-server backup-test/records.ts seed "$UPLOADS_DIR" | tail -n 1)
test -s "$UPLOADS_DIR/$attachment"
printf 'synthetic secret that must not be backed up\n' >"$UPLOADS_DIR/.env"

export RCLONE_CONFIG_TEST_TYPE=s3
export RCLONE_CONFIG_TEST_PROVIDER=Other
export RCLONE_CONFIG_TEST_ENDPOINT="$S3_ENDPOINT"
export RCLONE_CONFIG_TEST_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
export RCLONE_CONFIG_TEST_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
rclone mkdir test:source-bucket
rclone mkdir test:recovered-bucket
rclone mkdir test:repository-bucket
rclone mkdir test:legacy-bucket
rclone copyto "$UPLOADS_DIR/$attachment" "test:source-bucket/$attachment"

export BACKUP_AGE_IDENTITY_FILE="$scratch/identity"
recover() { pnpm exec tsx scripts/backup-recovery.ts "$@"; }
backup() { timeout 90 pnpm exec tsx scripts/backup-now.ts; }

stop_worker() {
  result=$?
  kill "$worker_pid" 2>/dev/null || true
  if test "$result" -ne 0; then tail -30 "$worker_log"; fi
  exit "$result"
}

export FAULTS="$scratch"
export REAL_PG_DUMP REAL_RESTIC
REAL_PG_DUMP=$(command -v pg_dump)
REAL_RESTIC=$(command -v restic)
mkdir "$scratch/bin"
cat >"$scratch/bin/pg_dump" <<'SH'
#!/bin/sh
test ! -f "$FAULTS/fail-dump" || exit 1
exec "$REAL_PG_DUMP" "$@"
SH
cat >"$scratch/bin/restic" <<'SH'
#!/bin/sh
set -eu
case "$1" in
  backup)
    if test -f "$FAULTS/fail-snapshot"; then
      "$REAL_RESTIC" "$@"
      exit 3
    fi
    ;;
  tag)
    if test -f "$FAULTS/skip-promotion"; then
      printf '{"message_type":"summary","changed_snapshots":0}\n'
      exit 0
    fi
    if test -f "$FAULTS/fail-pending-cleanup"; then
      for pending do :; done
      cp "$RESTIC_REPOSITORY/snapshots/$pending" "$FAULTS/pending-metadata"
      "$REAL_RESTIC" "$@"
      cp "$FAULTS/pending-metadata" "$RESTIC_REPOSITORY/snapshots/$pending"
      exit 1
    fi
    ;;
  forget) echo prune >>"$FAULTS/prune.log" ;;
esac
exec "$REAL_RESTIC" "$@"
SH
chmod +x "$scratch/bin/pg_dump" "$scratch/bin/restic"
node backup-test/alerts.cjs "$scratch/alerts.log" &
alert_server=$!
trap 'kill "$alert_server"; rm -rf "$scratch"' EXIT

expect_failure() {
  expected=$1
  shift
  if "$@" >"$scratch/failure.log" 2>&1; then
    printf 'Expected failure: %s\n' "$expected" >&2
    exit 1
  fi
  grep -F "$expected" "$scratch/failure.log"
}

(
  unset S3_ENDPOINT BACKUP_AGE_IDENTITY_FILE
  export BACKUP_MODE=combined RESTIC_REPOSITORY="$scratch/local-repository"
  restic init
  worker_log="$scratch/local-worker.log"
  PATH="$scratch/bin:$PATH" SENTRY_DSN=http://synthetic@127.0.0.1:3911/1 \
    env -u DATABASE_URL pnpm worker >"$worker_log" 2>&1 &
  worker_pid=$!
  trap stop_worker EXIT
  backup
  export BACKUP_AGE_IDENTITY_FILE="$scratch/identity"
  export BACKUP_RESTORE_DATABASE_URL="${DATABASE_URL%/*}/local_recovered"
  export BACKUP_RESTORE_UPLOADS_DIR="$scratch/recovered"
  mkdir "$BACKUP_RESTORE_UPLOADS_DIR"
  recover drill
  recover restore
  cmp "$UPLOADS_DIR/$attachment" "$BACKUP_RESTORE_UPLOADS_DIR/$attachment"
  restic ls --host "$BACKUP_SET" --tag opentab-complete-v1 latest >"$scratch/snapshot-paths"
  grep -F "$attachment" "$scratch/snapshot-paths"
  if grep -F '/.env' "$scratch/snapshot-paths"; then
    echo "An env file entered the backup" >&2
    exit 1
  fi
  DATABASE_URL="$BACKUP_RESTORE_DATABASE_URL" pnpm exec tsx --conditions=react-server backup-test/records.ts check
  mkdir "$scratch/no-replace"
  BACKUP_RESTORE_UPLOADS_DIR="$scratch/no-replace" \
    expect_failure "Creating a fresh recovery database" recover restore

  BACKUP_AGE_IDENTITY_FILE="$scratch/wrong-identity" expect_failure "Decrypting the database dump" recover drill
  BACKUP_SET=missing expect_failure "No matching completed" recover drill
  before=$(restic snapshots --json --tag opentab-complete-v1)
  mv "$UPLOADS_DIR/$attachment" "$scratch/missing"
  expect_failure "Backup failed:" backup
  mv "$scratch/missing" "$UPLOADS_DIR/$attachment"
  touch "$FAULTS/fail-dump"
  expect_failure "Could not produce the age-encrypted PostgreSQL dump" backup
  rm "$FAULTS/fail-dump"
  touch "$FAULTS/fail-snapshot"
  expect_failure "Creating recovery point: restic failed (3)" backup
  rm "$FAULTS/fail-snapshot"
  touch "$FAULTS/skip-promotion"
  expect_failure "Restic did not mark the new recovery point complete" backup
  rm "$FAULTS/skip-promotion"
  test "$(wc -l <"$FAULTS/prune.log")" -eq 1
  test "$before" = "$(restic snapshots --json --tag opentab-complete-v1)"
  restic snapshots --json --tag opentab-pending-v1 | grep -q 'opentab-pending-v1'
  touch "$FAULTS/fail-pending-cleanup"
  backup
  rm "$FAULTS/fail-pending-cleanup"
  grep -F 'backup published but pending snapshot cleanup failed' "$scratch/local-worker.log"
  test "$before" != "$(restic snapshots --json --tag opentab-complete-v1)"
  recover drill
  grep -F '"msg":"job failed"' "$scratch/local-worker.log" | grep -F '"level":"error"'
  for _ in $(seq 1 10); do
    if test -s "$scratch/alerts.log"; then break; fi
    sleep 1
  done
  grep -F "Backup job failure delivered" "$scratch/alerts.log"

  # One table the backup role cannot read: the backup fails and publishes nothing; db-sync repairs it.
  before=$(restic snapshots --json --tag opentab-complete-v1)
  psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "REVOKE SELECT ON contact FROM opentab_backup"
  expect_failure "Backup failed:" backup
  test "$before" = "$(restic snapshots --json --tag opentab-complete-v1)"
  pnpm --filter @opentab/db db:migrate
  backup

  incomplete="$scratch/missing-attachment"
  mkdir -p "$incomplete/uploads"
  restic dump latest /manifest.json --host "$BACKUP_SET" --tag opentab-complete-v1 >"$incomplete/manifest.json"
  restic dump latest /database.dump.age --host "$BACKUP_SET" --tag opentab-complete-v1 >"$incomplete/database.dump.age"
  cd "$incomplete"
  snapshot=$(restic backup --json --host "$BACKUP_SET" --tag opentab-complete-v1 \
    database.dump.age manifest.json uploads | tail -n 1 | node -pe 'JSON.parse(require("node:fs").readFileSync(0)).snapshot_id')
  cd /app/apps/web
  expect_failure "Missing or invalid attachment in backup" recover drill "$snapshot"
)

(
  export BACKUP_MODE=combined S3_BUCKET=source-bucket REDIS_URL=redis://redis:6379/1
  export RESTIC_REPOSITORY="s3:$S3_ENDPOINT/repository-bucket"
  restic init
  worker_log="$scratch/s3-worker.log"
  BACKUP_AGE_IDENTITY_FILE= env -u DATABASE_URL pnpm worker >"$worker_log" 2>&1 &
  worker_pid=$!
  trap stop_worker EXIT
  backup
  export BACKUP_RESTORE_DATABASE_URL="${DATABASE_URL%/*}/s3_recovered"
  export BACKUP_RESTORE_S3_BUCKET=recovered-bucket
  recover drill
  recover restore
  rclone copyto "test:recovered-bucket/$attachment" "$scratch/receipt-from-s3"
  cmp "$UPLOADS_DIR/$attachment" "$scratch/receipt-from-s3"
  DATABASE_URL="$BACKUP_RESTORE_DATABASE_URL" pnpm exec tsx --conditions=react-server backup-test/records.ts check
  before=$(restic snapshots --json --tag opentab-complete-v1)
  rclone deletefile "test:source-bucket/$attachment"
  expect_failure "Backup failed:" backup
  test "$before" = "$(restic snapshots --json --tag opentab-complete-v1)"
)

(
  export BACKUP_MODE=database REDIS_URL=redis://redis:6379/2
  export BACKUP_S3_BUCKET=legacy-bucket BACKUP_S3_REGION=us-east-1
  export BACKUP_S3_ENDPOINT="$S3_ENDPOINT"
  export BACKUP_S3_ACCESS_KEY="$S3_ACCESS_KEY_ID" BACKUP_S3_SECRET_KEY="$S3_SECRET_ACCESS_KEY"
  worker_log="$scratch/legacy-worker.log"
  env -u DATABASE_URL pnpm worker >"$worker_log" 2>&1 &
  worker_pid=$!
  trap stop_worker EXIT
  backup
  object=$(rclone lsf --files-only test:legacy-bucket/db)
  test -n "$object"
  rclone copyto "test:legacy-bucket/db/$object" "$scratch/legacy.age"
  age --decrypt -i "$BACKUP_AGE_IDENTITY_FILE" -o "$scratch/legacy.dump" "$scratch/legacy.age"
  pg_restore --list "$scratch/legacy.dump" >"$scratch/legacy-toc"
  grep -F 'TABLE public document ' "$scratch/legacy-toc"
)

(
  export RESTIC_REPOSITORY="$scratch/local-repository"
  export BACKUP_RESTORE_DATABASE_URL="${DATABASE_URL%/*}/drill_only"
  malformed="$scratch/malformed"
  mkdir -p "$malformed/uploads"
  printf '{"version":1,"files":[]}\n' >"$malformed/manifest.json"
  printf 'not an age-encrypted dump\n' >"$malformed/database.dump.age"
  cd "$malformed"
  restic backup -q --host bad-archive --tag opentab-complete-v1 \
    database.dump.age manifest.json uploads
  cd /app/apps/web
  BACKUP_SET=bad-archive expect_failure "Decrypting the database dump" recover drill
  pg_dump "$DATABASE_URL" -Fc --schema-only -f "$scratch/schema.dump"
  rm "$malformed/database.dump.age"
  age -r "$BACKUP_AGE_PUBLIC_KEY" -o "$malformed/database.dump.age" "$scratch/schema.dump"
  cd "$malformed"
  restic backup -q --host empty-database --tag opentab-complete-v1 \
    database.dump.age manifest.json uploads
  cd /app/apps/web
  BACKUP_SET=empty-database expect_failure "Restore drill found no invoices" recover drill
)

# Make dated fixtures rather than waiting years or changing the system clock.
(
  export BACKUP_SET=retention-test RESTIC_REPOSITORY="$scratch/retention"
  restic init
  snapshot_at() {
    for set in "$BACKUP_SET" another-set; do
      restic backup -q --host "$set" --tag opentab-complete-v1 \
        --time "$1 00:00:00" "$scratch/legacy.age"
    done
  }
  for year in 2015 2016 2017 2018 2019 2020 2021 2022 2023 2024 2025 2026; do
    snapshot_at "$year-01-02"
  done
  for month in 02 03 04 05 06 07 08 09 10 11 12; do
    snapshot_at "2026-$month-02"
  done
  for day in $(seq 3 21); do
    snapshot_at "2026-12-$(printf '%02d' "$day")"
  done
  snapshot_ids() {
    snapshots=$(restic snapshots --json "$@") || return 1
    printf '%s' "$snapshots" | node -e '
      const snapshots = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      console.log(snapshots.map(snapshot => snapshot.id).sort().join("\n"));
    '
  }
  before=$(snapshot_ids)
  recover retention-preview
  test "$before" = "$(snapshot_ids)"
  other=$(snapshot_ids --host another-set)
  pnpm exec tsx --conditions=react-server backup-test/records.ts prune
  test "$other" = "$(snapshot_ids --host another-set)"
  retained=$(restic snapshots --json --host "$BACKUP_SET")
  printf '%s\n' "$retained" | grep -qF '2020-01-02T'
  if printf '%s\n' "$retained" | grep -qF '2015-01-02T'; then
    echo "Old recovery point should have been pruned" >&2
    exit 1
  fi
)

printf 'Filesystem and S3 recovery, failed drill, and database-only compatibility passed.\n'
