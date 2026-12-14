#!/usr/bin/env bash
# Starts only a fresh ephemeral database from a cached image. No ports,
# credentials from the checkout, external networks, or production connections.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
image="postgres:17-alpine"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  printf 'Required Docker image is not cached: %s. No download attempted.\n' "$image" >&2
  exit 1
fi
scratch="$(mktemp -d "$repo/.offline-pos-postgres.XXXXXX")"
container=""
cleanup() {
  exec 3>&- || true
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -f "$scratch/first.sql" "$scratch/first.out" "$scratch/first.err" \
    "$scratch/retry.out" "$scratch/retry.err" "$scratch/mismatch.out" "$scratch/mismatch.err"
  rmdir "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
container="$(docker run --rm -d --pull never --network none \
  --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=offline_pos_probe \
  "$image")"

pg() {
  docker exec -i "$container" psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe "$@"
}
ready() {
  # Wait for the final server, not the image's temporary init server.
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres -d offline_pos_probe
}
for n in $(seq 1 90); do
  if ready; then break; fi
  sleep .2
done
if ! ready; then docker logs "$container" >&2; exit 1; fi

pg < scripts/fixtures/offline-pos-minimal.sql
for file in \
  20261202090000_print_jobs.sql \
  20261202093000_print_job_retry.sql \
  20261206100000_print_job_metrics.sql \
  20261206220000_print_jobs_remove_legacy_marker.sql \
  20261212160000_pos_include_cutlery.sql \
  20261213181000_pos_idempotency.sql; do
  pg < "supabase/migrations/$file"
done

# FIFO keeps the first transaction open deterministically after its sale is
# written. We only commit once pg_blocking_pids proves the retry is waiting.
mkfifo "$scratch/first.sql"
exec 3<>"$scratch/first.sql"
docker exec -i -e PGAPPNAME=offline_pos_first "$container" \
  psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe \
  < "$scratch/first.sql" > "$scratch/first.out" 2> "$scratch/first.err" &
first_pid=$!
sale_query() {
  # The only substitution is one of two constant order numbers below. The
  # generated server order number varies by request but is not part of the sale
  # identity, whereas cash details, actor and transaction key are frozen.
  cat <<SQL
SELECT public.create_pos_order_once(
  '99999999-9999-4999-8999-999999999999',
  jsonb_build_object(
    'order_number', '$1',
    'order_type', 'take_away',
    'payment_method', 'cash',
    'customer_name', 'Walk-in',
    'idempotency_key', '${4:-77777777-7777-4777-8777-777777777777}',
    'expected_total_cents', ${2:-1250},
    'sold_at', (SELECT value FROM public.probe_sale_time),
    'print_locally', true
  ),
  jsonb_build_array(jsonb_build_object(
    'menu_item_id', '11111111-1111-4111-8111-111111111111',
    'quantity', ${3:-1}, 'modifier_ids', '[]'::jsonb, 'notes', NULL
  ))
) ->> 'order_id';
SQL
}
pg -c "CREATE TABLE public.probe_sale_time AS SELECT to_char((now() - interval '1 hour') AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS value;"
printf 'BEGIN;\n%s\n' "$(sale_query 'MK-RACE-FIRST')" >&3
wait_for_pg() {
  local query="$1" n
  for n in $(seq 1 60); do
    if [[ "$(pg -c "$query")" == 't' ]]; then return 0; fi
    sleep .15
  done
  return 1
}
wait_for_pg "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='offline_pos_first' AND state='idle in transaction' AND query LIKE '%create_pos_order_once%');" || {
  cat "$scratch/first.err" >&2; printf 'First session never held the uncommitted sale.\n' >&2; exit 1;
}
sale_query 'MK-RACE-RETRY' | docker exec -i -e PGAPPNAME=offline_pos_retry "$container" \
  psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe \
  > "$scratch/retry.out" 2> "$scratch/retry.err" &
retry_pid=$!
wait_for_pg "SELECT EXISTS (SELECT 1 FROM pg_stat_activity r JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(r.pid)) WHERE r.application_name='offline_pos_retry' AND f.application_name='offline_pos_first');" || {
  cat "$scratch/retry.err" >&2; printf 'Retry was not observed blocked by the uncommitted sale.\n' >&2; exit 1;
}
sale_query 'MK-RACE-MISMATCH' 2500 2 | docker exec -i -e PGAPPNAME=offline_pos_mismatch "$container" \
  psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe \
  > "$scratch/mismatch.out" 2> "$scratch/mismatch.err" &
mismatch_pid=$!
wait_for_pg "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='offline_pos_mismatch' AND wait_event_type='Lock');" || {
  cat "$scratch/mismatch.err" >&2; printf 'Mismatched retry did not wait for competing sale.\n' >&2; exit 1;
}
printf 'COMMIT;\n\\q\n' >&3
if ! wait "$first_pid"; then cat "$scratch/first.err" >&2; exit 1; fi
if ! wait "$retry_pid"; then cat "$scratch/retry.err" >&2; exit 1; fi
if wait "$mismatch_pid"; then printf 'Concurrent mismatched body unexpectedly succeeded.\n' >&2; exit 1; fi
grep -q 'pos_idempotency_conflict' "$scratch/mismatch.err"
[[ ! -s "$scratch/mismatch.out" ]]
[[ -s "$scratch/first.out" ]]
cmp "$scratch/first.out" "$scratch/retry.out"
[[ "$(pg -c "SELECT (SELECT count(*) FROM public.orders), (SELECT count(*) FROM public.payments), (SELECT count(*) FROM public.print_jobs);")" == '1|1|0' ]]
[[ "$(pg -c "SELECT method='cash' AND amount_cents=1250 AND paid_at=(SELECT value::timestamptz FROM public.probe_sale_time) FROM public.payments;")" == 't' ]]
# An abandoned writer can also roll back after doing all work but before
# acknowledgement. Its blocked retry must take ownership and commit once.
exec 3>&-
exec 3<>"$scratch/first.sql"
docker exec -i -e PGAPPNAME=offline_pos_first "$container" \
  psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe \
  < "$scratch/first.sql" > "$scratch/first.out" 2> "$scratch/first.err" &
first_pid=$!
second_key='77777777-7777-4777-8777-777777777778'
printf 'BEGIN;\n%s\n' "$(sale_query 'MK-ROLLBACK-FIRST' 1250 1 "$second_key")" >&3
wait_for_pg "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='offline_pos_first' AND state='idle in transaction' AND query LIKE '%create_pos_order_once%');" || {
  cat "$scratch/first.err" >&2; printf 'First writer never held the sale to roll back.\n' >&2; exit 1;
}
sale_query 'MK-ROLLBACK-RETRY' 1250 1 "$second_key" | docker exec -i -e PGAPPNAME=offline_pos_retry "$container" \
  psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d offline_pos_probe \
  > "$scratch/retry.out" 2> "$scratch/retry.err" &
retry_pid=$!
wait_for_pg "SELECT EXISTS (SELECT 1 FROM pg_stat_activity r JOIN pg_stat_activity f ON f.pid=ANY(pg_blocking_pids(r.pid)) WHERE r.application_name='offline_pos_retry' AND f.application_name='offline_pos_first');" || {
  cat "$scratch/retry.err" >&2; printf 'Rollback retry never waited for the competing sale.\n' >&2; exit 1;
}
printf 'ROLLBACK;\n\\q\n' >&3
if ! wait "$first_pid"; then cat "$scratch/first.err" >&2; exit 1; fi
if ! wait "$retry_pid"; then cat "$scratch/retry.err" >&2; exit 1; fi
[[ -s "$scratch/retry.out" && -s "$scratch/first.out" ]]
[[ "$(cat "$scratch/first.out")" != "$(cat "$scratch/retry.out")" ]]
[[ "$(pg -c "SELECT count(*) FROM public.orders WHERE order_number='MK-ROLLBACK-FIRST'")" == '0' ]]
[[ "$(pg -c "SELECT count(*) FROM public.orders o JOIN public.payments p ON p.order_id=o.id WHERE o.order_number='MK-ROLLBACK-RETRY' AND p.method='cash' AND p.amount_cents=1250")" == '1' ]]
[[ "$(pg -c "SELECT count(*) FROM public.print_jobs;")" == '0' ]]
printf '%s\n' 'Verified on PostgreSQL 17: identical retry blocked then returned the same order, the changed retry was rejected, one cash payment kept its original paid time, and no server print jobs queued. On rollback, the waiting retry took ownership and committed exactly once.'
