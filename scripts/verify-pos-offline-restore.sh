#!/usr/bin/env bash
# Rehearse a logical restore using only synthetic data and an isolated,
# disposable PostgreSQL instance. Never accepts a database URL or a dump.
set -euo pipefail
export LC_ALL=C
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
image=postgres:17-alpine
fixtures=scripts/fixtures/offline-pos-restore
migrations=supabase/migrations
repair="$migrations/20261214100000_pos_restore_permissions.sql"
verifier=scripts/backups/verify_pos_permissions.sql
cutoff=20261212160000_pos_include_cutlery.sql
# A remote Docker context is not the developer's disposable local sandbox.
# DOCKER_CONTEXT, when set, overrides DOCKER_HOST in the Docker CLI.
context="$(docker context show)"
docker_host="$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')"
if [[ -z "${DOCKER_CONTEXT:-}" && -n "${DOCKER_HOST:-}" ]]; then docker_host="$DOCKER_HOST"; fi
case "$docker_host" in
  unix://*) ;;
  *) printf '%s\n' 'Refusing to run the rehearsal on a non-local Docker context.' >&2; exit 1 ;;
esac
if ! docker image inspect "$image" >/dev/null 2>&1; then
  printf 'Required Docker image is not cached: %s. No download attempted.\n' "$image" >&2
  exit 1
fi
for file in "$repair" "$verifier"; do
  [[ -f "$file" ]] || { printf 'Required file is missing: %s\n' "$file" >&2; exit 1; }
done

scratch="$(mktemp -d "$repo/.offline-pos-restore.XXXXXX")"
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -f "$scratch/before" "$scratch/restored" "$scratch/replayed" "$scratch/rejected" "$scratch/replay-result"
  rmdir "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

container="$(docker run --rm -d --pull never --network none \
  --tmpfs /var/lib/postgresql/data:rw,size=450m \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=baseline \
  "$image" -c wal_level=logical -c max_wal_size=160MB -c min_wal_size=48MB)"

pg() {
  local db="$1"
  shift
  docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
ready() {
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres -d baseline
}
new_db() {
  docker exec "$container" createdb -U postgres "$1"
}
dump_db() {
  docker exec "$container" pg_dump -U postgres -Fc -d "$1" -f "$2"
}
restore_db() {
  local db="$1" dump="$2"
  shift 2
  docker exec "$container" pg_restore -U postgres --exit-on-error --no-owner -d "$db" "$@" "$dump"
}
expect_row() {
  local result="$1" expected="$2"
  grep -Fxq "$expected" "$result" || {
    printf 'Missing expected assertion row: %s\n' "$expected" >&2
    exit 1
  }
}

for _ in $(seq 1 90); do
  if ready; then break; fi
  sleep .2
done
if ! ready; then docker logs "$container" >&2; exit 1; fi

printf '%s\n' 'Building synthetic baseline from historical migrations...'
pg baseline < "$fixtures/fixture.sql"
count=0
found_cutoff=false
baseline_files=()
for file in "$migrations"/*.sql; do
  baseline_files+=("$file")
  count=$((count + 1))
  if [[ "${file##*/}" == "$cutoff" ]]; then found_cutoff=true; break; fi
done
if [[ "$found_cutoff" != true || "$count" != 127 ]]; then
  printf 'Unexpected historical migration scope: %s through %s\n' "$count" "$file" >&2
  exit 1
fi
# Stream in migration order through one psql session. Do not use --single-transaction:
# historical files already manage their own transactions.
{
  for file in "${baseline_files[@]}"; do
    cat "$file"
    printf '\nRESET ALL; RESET ROLE;\n'
  done
} | pg baseline
pg baseline < "$fixtures/seed.sql" >/dev/null
dump_db baseline /tmp/baseline.dump

printf '%s\n' 'Restoring pre-change baseline with its grants, then upgrading...'
new_db upgraded
restore_db upgraded /tmp/baseline.dump
for file in \
  20261213181000_pos_idempotency.sql \
  20261213182000_pos_payment_date_reports.sql \
  20261213183000_guard_uncertain_print_jobs.sql \
  20261214100000_pos_restore_permissions.sql; do
  pg upgraded < "$migrations/$file"
done
pg upgraded < "$verifier"
pg upgraded < "$fixtures/sales.sql" >/dev/null
pg upgraded < "$fixtures/check.sql" > "$scratch/before"
grep -q '^orders|3|5600|' "$scratch/before"
grep -q '^payments|3|5600|' "$scratch/before"
grep -q '^ledger|2|' "$scratch/before"
grep -q '^reports|QA-LOCAL|cash|1400|' "$scratch/before"
grep -q '^reports|QA-QR|qr_pay|2800|' "$scratch/before"
grep -q '^print states|QA-LOCAL|||$' "$scratch/before"
expect_row "$scratch/before" 'print states|QA-OLD|receipt|failed|PRINT_OUTCOME_UNCERTAIN:'
expect_row "$scratch/before" 'print states|QA-OLD|kitchen_docket|failed|PRINT_OUTCOME_UNCERTAIN:'
expect_row "$scratch/before" 'staff reports|3|5600'
expect_row "$scratch/before" 'staff summary|3|5600'
expect_row "$scratch/before" 'staff items|4'
expect_row "$scratch/before" 'staff sources|3'
[[ "$(pg upgraded -c "SELECT count(*) FROM public.print_jobs pj JOIN public.orders o ON o.id=pj.order_id WHERE o.order_number='QA-QR' AND pj.status='printed';")" == '1' ]]
[[ "$(pg upgraded -c "SELECT ((report_paid_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date=(now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date-1) FROM public.sales_report_paid_orders WHERE order_number='QA-LOCAL';")" == 't' ]]
dump_db upgraded /tmp/upgraded.dump

printf '%s\n' 'Restoring without privileges and checking the refusal path...'
new_db target
# Recreate the self-hosted stack's public default grants before restoring a
# dump with ACLs intentionally omitted. Cluster roles already exist.
sed -n '/^ALTER DEFAULT PRIVILEGES /p' "$fixtures/fixture.sql" | pg target
restore_db target /tmp/upgraded.dump --no-privileges
# A bare PostgreSQL image has no Supabase bootstrap. Mirror the managed auth
# schema's client usage grant only; the repair must restore the POS ACLs.
pg target -c 'GRANT USAGE ON SCHEMA auth TO authenticated, service_role'
# Deliberately reproduce the old documented workaround, which doesn't cover
# objects introduced after December 9. It must not pass the new verifier.
for file in \
  20261209190000_restore_function_execute_acls.sql \
  20261209230000_restore_table_privileges.sql; do
  pg target < "$migrations/$file"
done
if pg target < "$verifier" > "$scratch/rejected" 2>&1; then
  printf '%s\n' 'Verifier unexpectedly accepted the incomplete restore.' >&2
  exit 1
fi
if ! grep -q 'Offline POS ACL:' "$scratch/rejected"; then
  cat "$scratch/rejected" >&2
  printf '%s\n' 'Verifier failure was not the expected ACL refusal.' >&2
  exit 1
fi

printf '%s\n' 'Repairing privileges, repeating the repair, then replaying both sales...'
for _ in 1 2; do
  # Same atomic repair-and-verify step as the runbook; then reconnect.
  {
    echo 'BEGIN;'
    cat "$repair"
    echo
    cat "$verifier"
    echo
    echo 'COMMIT;'
  } | pg target
  pg target < "$verifier"
done
pg target < "$fixtures/check.sql" > "$scratch/restored"
diff -u "$scratch/before" "$scratch/restored"
pg target < "$fixtures/replay.sql" > "$scratch/replay-result"
expect_row "$scratch/replay-result" 'exact original responses|2|2'
pg target < "$fixtures/check.sql" > "$scratch/replayed"
diff -u "$scratch/before" "$scratch/replayed"

printf '%s\n' 'PASS: 127-migration baseline, supported upgrade, expected ACL refusal, repeatable repair, identical business rows and report totals, and two same-key sale replays without new payment or print effects.'
