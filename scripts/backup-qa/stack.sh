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
    -f "$root/docker-compose.yml" -f "$root/docker/docker-compose.stack-test.yml" "$@"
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
  docker rm -f stk-owner-db stk-owner-web >/dev/null 2>&1 || true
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
select 'role '||rolname||' super='||rolsuper||' bypass='||rolbypassrls||' login='||rolcanlogin||' createrole='||rolcreaterole from pg_roles where rolname in ('opentab_app', 'opentab_system')
union all
select 'member '||pg_get_userbyid(roleid)||' <- '||pg_get_userbyid(member)||' admin='||admin_option||' inherit='||inherit_option||' set='||set_option from pg_auth_members where pg_get_userbyid(roleid) in ('opentab_app', 'opentab_system') or pg_get_userbyid(member) in ('opentab_app', 'opentab_system')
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

# The app role sees its own organisation's invoice and not the other one's.
app_reads() { # project
  local got
  got=$(sqlin "$1" <<SQL | tail -n 1
set role opentab_app;
select set_config('app.org_id', '$ORG1', false);
select (count(*) filter (where org_id = '$ORG1'))||'/'||count(*) from invoice;
SQL
  )
  [ "$got" = "1/1" ] || fail "$1: app role saw '$got' invoices (own/all), wanted 1/1"
}

say "start the production stack"
mkenv stka 3000 "$A_PW"
dc stka up -d --wait
for b in uploads backups; do
  dc stka exec -T worker curl -fsS -X PUT "http://objects:5000/$b" >/dev/null
done

say "seed two organisations"
sqlin stka <<'SQL'
insert into organisation (name, slug) values ('Org One', 'stack-one'), ('Org Two', 'stack-two');
insert into contact (org_id, display_name) select id, 'Customer of '||slug from organisation;
insert into invoice (org_id, contact_id, invoice_number, issue_date, contact_name)
  select org_id, id, 'STACK-'||display_name, current_date, display_name from contact;
SQL
ORG1=$(echo "select id from organisation where slug = 'stack-one'" | sqlin stka)
app_reads stka

say "back up"
out=$(dc stka exec -T worker pnpm exec tsx scripts/backup-now.ts)
key=$(echo "$out" | sed -n 's/^Backup completed: //p')
[ -n "$key" ] || fail "no backup key in: $out"
# Signed request: the S3 stand-in refuses anonymous reads of a private object.
dc stka exec -T worker curl -fsS --aws-sigv4 "aws:amz:us-east-1:s3" --user stack-test:stack-test-secret \
  -H "x-amz-content-sha256: UNSIGNED-PAYLOAD" "http://objects:5000/backups/$key" >"$work/dump.age"
docker run --rm -i -v "$work/identity:/id:ro" --entrypoint age "$IMG" -d -i /id <"$work/dump.age" >"$work/dump"
test -s "$work/dump"
dc stka stop web worker
counts stka >"$work/a.counts"
rights stka >"$work/a.rights"
grep -q '^public.invoice 2$' "$work/a.counts" || fail "seed missing: $(cat "$work/a.counts")"

say "login checks"
# psql from another container: the postgres image trusts its own local connections.
lpsql() {
  docker run --rm --network stka_default -e PGPASSWORD="$QA_PW" postgres:16-alpine \
    psql -h db -U qa_web -d opentab -X -At -v VERBOSITY=sqlstate -c "$1"
}
# True when SET ROLE and set_config both refuse opentab_system with 42501.
refused() {
  local q out
  lpsql "select 1" >/dev/null 2>&1 || fail "qa_web cannot log in"
  for q in "SET ROLE opentab_system" "select set_config('role', 'opentab_system', false)"; do
    if out=$(lpsql "$q" 2>&1); then return 1; fi
    case $out in *42501*) ;; *) fail "'$q' failed with something else: $out" ;; esac
  done
}
echo "create role qa_web login password '$QA_PW' in role opentab_app" | sqlin stka
refused || fail "a login in opentab_app only reaches opentab_system"
echo "grant opentab_system to opentab_app" | sqlin stka
if refused; then fail "the check did not notice opentab_app in opentab_system"; fi
dc stka run --rm --no-deps db-sync
refused || fail "db-sync did not remove the membership"

say "restore into a second project"
mkenv stkb 3001 "$B_PW"
dc stkb up -d --wait db
dc stkb exec -T db sh -ec \
  'pg_restore --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <"$work/dump"
counts stkb >"$work/b.counts"
diff "$work/a.counts" "$work/b.counts" || fail "row counts differ"
dc stkb up -d --wait
rights stkb >"$work/b.rights"
diff "$work/a.rights" "$work/b.rights" || fail "rights differ"
app_reads stkb

say "database owner without superuser rights"
docker run -d --name stk-owner-db --network stka_default -e POSTGRES_PASSWORD="$A_PW" postgres:16-alpine >/dev/null
for _ in $(seq 30); do
  docker exec stk-owner-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
  sleep 1
done
sleep 2
docker exec -i stk-owner-db psql -X -q -v ON_ERROR_STOP=1 -U postgres <<SQL
create role qa_owner login createrole password '$QA_PW';
create database owned owner qa_owner;
\connect owned
create table public.foreign_t (id int);
SQL
ownerurl="postgres://qa_owner:$QA_PW@stk-owner-db:5432/owned"
out=$(docker run --rm --network stka_default -w /app/packages/db -e DATABASE_URL="$ownerurl" "$IMG" pnpm db:migrate 2>&1) \
  || { echo "$out"; fail "db-sync failed for an owner without superuser rights"; }
for word in opentab_system foreign_t; do
  echo "$out" | grep -q "$word" || { echo "$out"; fail "db-sync warning does not name $word"; }
done
docker run -d --name stk-owner-web --network stka_default --env-file "$work/stka.env" \
  -e NODE_ENV=production -e DATABASE_URL="$ownerurl" -e REDIS_URL=redis://redis:6379 \
  -e GOTENBERG_URL=http://gotenberg:3000 "$IMG" >/dev/null
for _ in $(seq 45); do
  docker exec stk-owner-web curl -fsS http://localhost:3000/api/healthz >/dev/null 2>&1 && ok=1 && break
  sleep 2
done
[ "${ok:-}" = 1 ] || { docker logs --tail 40 stk-owner-web; fail "web did not start on that database"; }
say "all checks passed"
