#!/usr/bin/env bash
# Runs the production Compose stack and checks database setup, role separation,
# backup and restore (CI job "Production stack backup and restore").
# Needs the image built as opentab:ci. Uses throwaway secrets made here.
set -euo pipefail
umask 077

IMG=${OPENTAB_IMAGE:-opentab:ci}
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)

for v in A_PW B_PW QA_PW ENCRYPTION_KEY AI_ENCRYPTION_KEY BETTER_AUTH_SECRET; do
  printf -v "$v" %s "$(openssl rand -hex 32)"
  echo "::add-mask::${!v}"
done

say() { echo "== $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
# dc <project> <compose args>: the production file plus the test additions.
dc() {
  local p=$1; shift
  docker compose -p "$p" --env-file "$work/$p.env" \
    -f "$root/docker-compose.yml" -f "$root/docker/docker-compose.stack-test.yml" ${DC_EXTRA:+-f "$DC_EXTRA"} "$@"
}
# sqlin <project>: runs the SQL on stdin in that project's database, as its owner.
sqlin() {
  dc "$1" exec -T db sh -ec 'psql -X -q -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}

cleanup() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    for p in stka stkb; do
      [ -f "$work/$p.env" ] && dc "$p" logs --no-color --tail 40 db-sync web worker || true
    done
  fi
  docker rm -f stk-crole-db stk-crole-web stk-crole-worker stk-plain-db stk-plain-web stk-plain-worker >/dev/null 2>&1 || true
  for p in stka stkb; do
    [ -f "$work/$p.env" ] && dc "$p" down -v >/dev/null 2>&1 || true
  done
  rm -rf "$work"
  exit "$rc"
}
trap cleanup EXIT

say "make an age key"
docker run --rm --entrypoint age-keygen "$IMG" >"$work/identity" 2>/dev/null
RECIPIENT=$(docker run --rm -i --entrypoint age-keygen "$IMG" -y <"$work/identity")

mkenv() { # project port postgres-password
  cat >"$work/$1.env" <<ENV
OPENTAB_IMAGE=$IMG
OPENTAB_PULL_POLICY=never
OPENTAB_PORT=$2
APP_URL=http://127.0.0.1:$2
POSTGRES_PASSWORD=$3
BETTER_AUTH_SECRET=$BETTER_AUTH_SECRET
PUBLIC_REGISTRATION=on
ENCRYPTION_KEY=$ENCRYPTION_KEY
AI_ENCRYPTION_KEY=$AI_ENCRYPTION_KEY
S3_ENDPOINT=http://objects:5000
S3_REGION=us-east-1
S3_BUCKET=uploads
S3_ACCESS_KEY_ID=stack-test
S3_SECRET_ACCESS_KEY=stack-test-secret
BACKUP_S3_BUCKET=backups
BACKUP_S3_REGION=us-east-1
BACKUP_S3_ENDPOINT=http://objects:5000
BACKUP_S3_ACCESS_KEY=stack-test
BACKUP_S3_SECRET_KEY=stack-test-secret
BACKUP_AGE_PUBLIC_KEY=$RECIPIENT
ENV
}

# Row count per table, then every right and membership of our two roles.
counts() {
  sqlin "$1" <<'SQL'
select n.nspname||'.'||c.relname||' '||(xpath('/row/c/text()', query_to_xml(format('select count(*) c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'drizzle') and c.relkind = 'r' order by 1;
SQL
}
rights() {
  sqlin "$1" <<'SQL'
select * from (
select 'role '||rolname||' super='||rolsuper||' bypass='||rolbypassrls||' login='||rolcanlogin||' createrole='||rolcreaterole from pg_roles where rolname in ('opentab_app', 'opentab_system', 'opentab_backup')
union all
select 'member '||pg_get_userbyid(roleid)||' <- '||pg_get_userbyid(member)||' admin='||admin_option||' inherit='||inherit_option||' set='||set_option from pg_auth_members where pg_get_userbyid(roleid) in ('opentab_app', 'opentab_system', 'opentab_backup') or pg_get_userbyid(member) in ('opentab_app', 'opentab_system', 'opentab_backup')
union all
select 'rel '||n.nspname||'.'||c.relname||' '||coalesce(c.relacl::text, '-') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'drizzle') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
union all
select 'col '||c.relname||'.'||a.attname||' '||a.attacl::text from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace where a.attacl is not null and n.nspname = 'public'
union all
select 'fn '||p.oid::regprocedure::text||' '||coalesce(p.proacl::text, '-') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
union all
select 'nsp '||nspname||' '||coalesce(nspacl::text, '-') from pg_namespace where nspname in ('public', 'drizzle')
union all
select 'defacl '||pg_get_userbyid(defaclrole)||' '||defaclobjtype::text||' '||defaclacl::text from pg_default_acl
) x(l) order by 1;
SQL
}

# The app role sees its own organisation's invoice and document, not the other org's.
app_reads() { # project
  local t got
  for t in invoice document; do
    got=$(sqlin "$1" <<SQL | tail -n 1
set role opentab_app;
select set_config('app.org_id', '$ORG1', false);
select (count(*) filter (where org_id = '$ORG1'))||'/'||count(*) from $t;
SQL
    )
    [ "$got" = "1/1" ] || fail "$1: app role saw '$got' $t rows (own/all), wanted 1/1"
  done
}

# The stored rights must be the listed ones, not only equal on both sides of the restore.
check_rights() {
  local f=$1
  grep -Fxq 'role opentab_app super=false bypass=false login=false createrole=false' "$f" \
    || fail "missing role line: opentab_app"
  grep -Fxq 'role opentab_system super=false bypass=true login=false createrole=false' "$f" \
    || fail "missing role line: opentab_system"
  grep -Fxq 'role opentab_backup super=false bypass=true login=false createrole=false' "$f" \
    || fail "missing role line: opentab_backup"
  grep -Fxq 'member opentab_backup <- opentab_system admin=false inherit=false set=true' "$f" \
    || fail "missing membership: opentab_system in opentab_backup"
  grep -Eq '^rel public\.contact .*opentab_backup=r/' "$f" \
    || fail "missing grant: public.contact opentab_backup=r/"
  grep -Eq '^rel public\.job_outbox .*opentab_system=rwd/' "$f" \
    || fail "missing grant: public.job_outbox opentab_system=rwd/"
  grep -Eq '^rel public\.invoice .*opentab_app=arwd/' "$f" \
    || fail "missing grant: public.invoice opentab_app=arwd/"
  grep -Eq '^rel public\.document .*opentab_app=arwd/' "$f" \
    || fail "missing grant: public.document opentab_app=arwd/"
}
# backup_now <project>: a real job in that project's worker; sets $key. A hung job is cut at 120 s
# and the failure handler prints the service logs.
backup_now() {
  local out
  out=$(dc "$1" exec -T worker timeout 120 pnpm exec tsx scripts/backup-now.ts) \
    || fail "backup-now failed or timed out in $1"
  key=$(echo "$out" | sed -n 's/^Backup completed: //p')
  [ -n "$key" ] || fail "no backup key in: $out"
}

say "start the production stack"
mkenv stka 3000 "$A_PW"
dc stka up -d --wait
mkbuckets() { for b in uploads backups; do dc "$1" exec -T worker curl -fsS -X PUT "http://objects:5000/$b" >/dev/null; done; }
mkbuckets stka

say "seed two organisations"
sqlin stka <<'SQL'
insert into organisation (name, slug) values ('Org One', 'stack-one'), ('Org Two', 'stack-two');
insert into contact (org_id, display_name) select id, 'Customer of '||slug from organisation;
insert into invoice (org_id, contact_id, invoice_number, issue_date, contact_name)
  select org_id, id, 'STACK-'||display_name, current_date, display_name from contact;
insert into document (org_id, contact_id, kind, direction, type_code, origin, issuer, status, number, counterparty_name, issue_date, currency_code, exchange_rate, amounts_mode, line_net_total, tax_exclusive_total, vat_total, tax_inclusive_total, payable_total)
  select org_id, id, 'invoice', 'sale', '380', 'manual', 'opentab', 'issued', 'STACK-DOC-'||display_name, display_name, current_date, 'EUR', 1, 'recorded', '20.00', '20.00', '4.80', '24.80', '24.80' from contact;
SQL
ORG1=$(echo "select id from organisation where slug = 'stack-one'" | sqlin stka)
app_reads stka

say "back up"
backup_now stka
# Signed request with the worker's own backup login: the S3 stand-in refuses anonymous reads.
dc stka exec -T worker sh -c 'curl -fsS --aws-sigv4 aws:amz:us-east-1:s3 --user "$BACKUP_S3_ACCESS_KEY:$BACKUP_S3_SECRET_KEY" \
  -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" "http://objects:5000/backups/$0"' "$key" >"$work/dump.age"
docker run --rm -i -v "$work/identity:/id:ro" --entrypoint age "$IMG" -d -i /id <"$work/dump.age" >"$work/dump"
test -s "$work/dump"
dc stka stop web worker
counts stka >"$work/a.counts"
rights stka >"$work/a.rights"
grep -q '^public.invoice 2$' "$work/a.counts" || fail "seed missing: $(cat "$work/a.counts")"
grep -q '^public.document 2$' "$work/a.counts" || fail "seed missing: $(cat "$work/a.counts")"
check_rights "$work/a.rights"

say "login checks"
# psql from another container: the postgres image trusts its own local connections.
lpsql() {
  docker run --rm --network stka_default -e PGPASSWORD="$QA_PW" postgres:16-alpine \
    psql -h db -U qa_web -d opentab -X -At -v VERBOSITY=sqlstate -c "$1"
}
ROLE_QUERIES=()
for r in opentab_system opentab_backup; do
  ROLE_QUERIES+=("SET ROLE $r" "select set_config('role', '$r', false)")
done
# True when both ways to switch refuse both roles with 42501.
refused() {
  local q out
  lpsql "select 1" >/dev/null 2>&1 || fail "qa_web cannot log in"
  for q in "${ROLE_QUERIES[@]}"; do
    if out=$(lpsql "$q" 2>&1); then return 1; fi
    case $out in *42501*) ;; *) fail "'$q' failed with something else: $out" ;; esac
  done
}
# True when both ways to switch work: the control that shows the check can see a membership.
reaches() { local q; for q in "${ROLE_QUERIES[@]}"; do lpsql "$q" >/dev/null 2>&1 || return 1; done; }
echo "create role qa_web login password '$QA_PW' in role opentab_app" | sqlin stka
refused || fail "a login in opentab_app only reaches opentab_system"
echo "grant opentab_system to opentab_app" | sqlin stka
reaches || fail "with opentab_app in opentab_system, SET ROLE and set_config should both work"
out=$(dc stka run --rm --no-deps db-sync 2>&1) || { echo "$out"; fail "db-sync failed"; }
case $out in *"permission denied to set role"*) fail "db-sync warned about the backup role on the standard stack";; esac
refused || fail "db-sync did not remove the membership"

say "restore into a second project"
mkenv stkb 3001 "$B_PW"
dc stkb up -d --wait db
dc stkb exec -T db sh -ec \
  'pg_restore --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <"$work/dump"
counts stkb >"$work/b.counts"
diff "$work/a.counts" "$work/b.counts" || fail "row counts differ"
dc stkb up -d --wait
mkbuckets stkb
backup_now stkb
rights stkb >"$work/b.rights"
diff "$work/a.rights" "$work/b.rights" || fail "rights differ"
check_rights "$work/b.rights"
app_reads stkb

# A browser upload of 10 MiB: the image must run with the settings of next.config.ts.
# After the row counts are compared, because it signs up a user.
if [ -n "${UPLOAD_CHECK:-}" ]; then
  say "upload a receipt of 10 MiB in a browser"
  node "$root/scripts/stack-qa/upload-check.mjs" http://127.0.0.1:3001
fi

# backup_fails <project>: true when a backup job fails, as it must; its output stays in $work/job.out.
backup_fails() { ! dc "$1" exec -T worker timeout 120 pnpm exec tsx scripts/backup-now.ts >"$work/job.out" 2>&1; }
# objects_in <project>: how many database dumps the backup bucket holds. A failed request fails
# the call, so an unreachable bucket cannot look like "nothing changed".
objects_in() {
  dc "$1" exec -T worker sh -ec 'list=$(curl -fsS --aws-sigv4 aws:amz:us-east-1:s3 --user "$BACKUP_S3_ACCESS_KEY:$BACKUP_S3_SECRET_KEY" \
    -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" "http://objects:5000/backups?list-type=2&prefix=db/")
    printf "%s" "$list" | grep -o "<Key>" | wc -l | tr -d " "'
}
# role_leg <name> <SQL that breaks the backup role> [words the worker log must hold]
role_leg() {
  local n=$1 before after
  say "backup role: $n"
  before=$(objects_in stkb)
  [ "$before" -gt 0 ] || fail "the bucket holds no dump before the test ($n)"
  echo "$2" | sqlin stkb
  backup_fails stkb || fail "a backup succeeded with the role broken ($n)"
  after=$(objects_in stkb) || fail "could not list the bucket ($n)"
  [ "$after" = "$before" ] || fail "a failed backup left an object ($n)"
  if [ -n "${3:-}" ]; then
    dc stkb logs --no-color --tail 200 worker | grep -q "$3" || fail "worker log does not hold '$3' ($n)"
  fi
  dc stkb run --rm --no-deps db-sync >/dev/null
  backup_now stkb
}
role_leg "no read right on one table" "revoke select on contact from opentab_backup" "permission denied for table contact"
role_leg "no BYPASSRLS" "alter role opentab_backup nobypassrls"

say "backup through the documented worker login, with an app login that owns nothing"
sqlin stkb <<SQL
create role qa_app login password '$QA_PW' in role opentab_app;
create role opentab_worker login password '$QA_PW' nosuperuser bypassrls in role opentab_system;
SQL
printf 'services:\n  worker:\n    environment:\n      DATABASE_URL: postgres://qa_app:%s@db:5432/opentab\n' "$QA_PW" >"$work/worker-login.yml"
echo "SYSTEM_DATABASE_URL=postgres://opentab_worker:$QA_PW@db:5432/opentab" >>"$work/stkb.env"
DC_EXTRA="$work/worker-login.yml" dc stkb up -d --wait worker
backup_now stkb

say "the backup role cannot read another database on the same server"
dc stkb exec -T db sh -ec 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "create database other_db"'
dc stkb exec -T db sh -ec 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d other_db -c "create table t (id int)"'
if out=$(dc stkb exec -T db sh -ec 'psql -X -At -U "$POSTGRES_USER" -d other_db -c "set role opentab_backup; select 1 from t"' 2>&1); then
  fail "the backup role read a table of another database"
fi
echo "$out" | grep -q "permission denied for table t" || fail "wrong error for the other database: $out"

# owner_leg <name> <owner attributes> <words the db-sync warnings must name...>
# A fresh server each time: roles are shared by a whole server, so no earlier run may have made them.
owner_leg() {
  local n=$1 attrs=$2 ok=0 out ownerurl; shift 2
  say "database owner without superuser rights ($n)"
  docker run -d --name "stk-$n-db" --network stka_default -e POSTGRES_PASSWORD="$A_PW" postgres:16-alpine >/dev/null
  for _ in $(seq 30); do
    docker exec "stk-$n-db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
    sleep 1
  done
  sleep 2
  docker exec -i "stk-$n-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres <<SQL
create role qa_owner login $attrs password '$QA_PW';
create database owned owner qa_owner;
\connect owned
create table public.foreign_t (id int);
SQL
  ownerurl="postgres://qa_owner:$QA_PW@stk-$n-db:5432/owned"
  out=$(docker run --rm --network stka_default -w /app/packages/db -e DATABASE_URL="$ownerurl" "$IMG" pnpm db:migrate 2>&1) \
    || { echo "$out"; fail "db-sync failed for an owner without superuser rights ($n)"; }
  for word in "$@"; do
    echo "$out" | grep -q "$word" || { echo "$out"; fail "db-sync warning does not name $word ($n)"; }
  done
  docker run -d --name "stk-$n-web" --network stka_default --env-file "$work/stka.env" \
    -e NODE_ENV=production -e DATABASE_URL="$ownerurl" -e REDIS_URL=redis://redis:6379 \
    -e GOTENBERG_URL=http://gotenberg:3000 "$IMG" >/dev/null
  for _ in $(seq 45); do
    docker exec "stk-$n-web" curl -fsS http://localhost:3000/api/healthz >/dev/null 2>&1 && ok=1 && break
    sleep 2
  done
  [ "$ok" = 1 ] || { docker logs --tail 40 "stk-$n-web"; fail "web did not start on that database ($n)"; }
  # The owner's own login as BACKUP_DATABASE_URL: it reads its own tables, so the backup works.
  # The other tool's table is not the owner's, so it goes first.
  docker exec "stk-$n-db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d owned -c "drop table public.foreign_t"
  docker run -d --name "stk-$n-worker" --network stka_default --env-file "$work/stka.env" \
    -e NODE_ENV=production -e DATABASE_URL="$ownerurl" -e BACKUP_DATABASE_URL="$ownerurl" \
    -e REDIS_URL=redis://redis:6379 -e GOTENBERG_URL=http://gotenberg:3000 "$IMG" \
    node --conditions=react-server --import tsx ./worker.ts >/dev/null
  sleep 5
  docker run --rm --network stka_default --env-file "$work/stka.env" -e REDIS_URL=redis://redis:6379 "$IMG" \
    timeout 120 pnpm exec tsx scripts/backup-now.ts | grep -q '^Backup completed: ' \
    || { docker logs --tail 40 "stk-$n-worker"; fail "backup with the owner login failed ($n)"; }
  # What an operator does with the warning: run the printed SQL as printed (only the password is
  # replaced; statements that exist already fail and are skipped), set SYSTEM_DATABASE_URL, run
  # db-sync again, and back up with no BACKUP_DATABASE_URL.
  printf '%s\n' "$out" | grep -E '^(CREATE ROLE|GRANT ")' | sed "s/<password>/$QA_PW/g" \
    | docker exec -i "stk-$n-db" psql -X -q -U postgres >/dev/null 2>&1 || true
  docker rm -f "stk-$n-worker" >/dev/null
  local sysurl="postgres://opentab_worker:$QA_PW@stk-$n-db:5432/owned"
  out=$(docker run --rm --network stka_default -w /app/packages/db -e DATABASE_URL="$ownerurl" \
    -e SYSTEM_DATABASE_URL="$sysurl" "$IMG" pnpm db:migrate 2>&1) \
    || { echo "$out"; fail "db-sync failed after the printed SQL ($n)"; }
  case $out in *"db:migrate warning"*) echo "$out"; fail "db-sync still warns after the printed SQL and SYSTEM_DATABASE_URL ($n)";; esac
  docker run -d --name "stk-$n-worker" --network stka_default --env-file "$work/stka.env" \
    -e NODE_ENV=production -e DATABASE_URL="$ownerurl" -e SYSTEM_DATABASE_URL="$sysurl" \
    -e REDIS_URL=redis://redis:6379 -e GOTENBERG_URL=http://gotenberg:3000 "$IMG" \
    node --conditions=react-server --import tsx ./worker.ts >/dev/null
  sleep 5
  docker run --rm --network stka_default --env-file "$work/stka.env" -e REDIS_URL=redis://redis:6379 "$IMG" \
    timeout 120 pnpm exec tsx scripts/backup-now.ts | grep -q '^Backup completed: ' \
    || { docker logs --tail 40 "stk-$n-worker"; fail "backup through the printed SQL and SYSTEM_DATABASE_URL failed ($n)"; }
  # The next leg must not find this worker on the same Redis queue and let it take its job.
  docker rm -f "stk-$n-db" "stk-$n-web" "stk-$n-worker" >/dev/null
}
owner_leg crole createrole opentab_system foreign_t 'permission denied to set role'
owner_leg plain "" opentab_app opentab_system 'permission denied to set role'
say "all checks passed"
