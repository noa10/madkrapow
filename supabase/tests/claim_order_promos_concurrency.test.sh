#!/usr/bin/env bash
# Two real database connections prove that concurrent claims for the same
# single-use promo serialize on the promo row lock: exactly one claim wins, the
# other gets PROMO_UNAVAILABLE, and current_uses never exceeds max_uses.
# Runs in a throwaway database so it never touches the dev database's schema.
set -euo pipefail

CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_oxtauhhixztusjlxcipo}"
DB=claim_promo_concurrency
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PSQL=(docker exec -i "$CONTAINER" psql -X -U postgres -v ON_ERROR_STOP=1 -q -t)

admin() { "${PSQL[@]}" -d "$DB" "$@"; }

fail() { echo "not ok - $1"; exit 1; }

"${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB" >/dev/null

# Minimal stand-ins for the schema claim_order_promos touches.
"${PSQL[@]}" -d "$DB" >/dev/null <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE TABLE public.promo_codes (
  id uuid PRIMARY KEY,
  code text NOT NULL,
  discount_type text NOT NULL,
  discount_value integer NOT NULL,
  scope text NOT NULL,
  max_uses integer,
  current_uses integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  max_discount_cents integer,
  min_order_amount_cents integer,
  valid_from timestamptz,
  valid_until timestamptz
);
CREATE TABLE public.orders (
  id uuid PRIMARY KEY,
  order_number text NOT NULL,
  display_code text,
  subtotal_cents integer NOT NULL,
  delivery_fee_cents integer NOT NULL DEFAULT 0,
  discount_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL,
  promo_code_id uuid REFERENCES public.promo_codes(id) ON DELETE SET NULL,
  status text NOT NULL
);
CREATE TABLE public.order_promo_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  promo_id uuid NOT NULL REFERENCES public.promo_codes(id) ON DELETE RESTRICT,
  scope text NOT NULL,
  discount_cents integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
SQL

"${PSQL[@]}" -d "$DB" < "$ROOT/supabase/migrations/20261128160000_claim_order_promos.sql" >/dev/null

"${PSQL[@]}" -d "$DB" >/dev/null <<'SQL'
INSERT INTO public.promo_codes (
  id, code, discount_type, discount_value, scope, max_uses, current_uses,
  is_active, valid_from, valid_until
) VALUES (
  'a0000000-0000-0000-0000-0000000000c1', 'CONCURRENT-ONCE', 'fixed', 300, 'order',
  1, 0, true, '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'
);
INSERT INTO public.orders (
  id, order_number, subtotal_cents, delivery_fee_cents, discount_cents,
  total_cents, promo_code_id, status
) VALUES
  ('b0000000-0000-0000-0000-0000000000c1', 'CONC-01', 1001, 0, 300, 701,
   'a0000000-0000-0000-0000-0000000000c1', 'pending'),
  ('b0000000-0000-0000-0000-0000000000c2', 'CONC-02', 1001, 0, 300, 701,
   'a0000000-0000-0000-0000-0000000000c1', 'pending');
SQL

claim_session() {
  local order_id=$1 sleep_seconds=$2 log=$3
  "${PSQL[@]}" -d "$DB" -c "BEGIN" \
    -c "SELECT public.claim_order_promos('$order_id', '[{\"promo_id\":\"a0000000-0000-0000-0000-0000000000c1\",\"scope\":\"order\",\"discount_cents\":300}]'::jsonb)" \
    -c "SELECT pg_sleep($sleep_seconds)" \
    -c "COMMIT" >"$log" 2>&1
}

claim_session b0000000-0000-0000-0000-0000000000c1 2 /tmp/claim_promo_holder.log &
holder=$!
sleep 0.7
claim_session b0000000-0000-0000-0000-0000000000c2 0 /tmp/claim_promo_waiter.log &
waiter=$!

sleep 0.5
waiting=$("${PSQL[@]}" -d "$DB" -c "SELECT count(*) FROM pg_locks WHERE NOT granted AND locktype = 'transactionid'" | tr -d '[:space:]')
[ "$waiting" -ge 1 ] || fail "the second claim did not wait for the first claim's row lock"

wait "$holder" || fail "the first claim failed"
if wait "$waiter"; then
  fail "the second claim succeeded; the single-use promo was over-redeemed"
fi
grep -q "PROMO_UNAVAILABLE" /tmp/claim_promo_waiter.log || fail "the second claim did not fail with PROMO_UNAVAILABLE"

uses=$("${PSQL[@]}" -d "$DB" -c "SELECT current_uses FROM public.promo_codes WHERE id = 'a0000000-0000-0000-0000-0000000000c1'" | tr -d '[:space:]')
[ "$uses" = "1" ] || fail "current_uses is $uses, expected 1"

applications=$("${PSQL[@]}" -d "$DB" -c "SELECT count(*) FROM public.order_promo_applications" | tr -d '[:space:]')
[ "$applications" = "1" ] || fail "expected exactly one application row, got $applications"

loser_applications=$("${PSQL[@]}" -d "$DB" -c "SELECT count(*) FROM public.order_promo_applications WHERE order_id = 'b0000000-0000-0000-0000-0000000000c2'" | tr -d '[:space:]')
[ "$loser_applications" = "0" ] || fail "the losing order kept $loser_applications application rows"

echo "ok - concurrent claims for one single-use promo serialize; exactly one wins and the counter stays at 1"

# An exact replay for the winning order is idempotent and must not increment again.
replay=$("${PSQL[@]}" -d "$DB" -c "SELECT public.claim_order_promos('b0000000-0000-0000-0000-0000000000c1', '[{\"promo_id\":\"a0000000-0000-0000-0000-0000000000c1\",\"scope\":\"order\",\"discount_cents\":300}]'::jsonb)" 2>&1 | tr -d '[:space:]')
uses_after_replay=$("${PSQL[@]}" -d "$DB" -c "SELECT current_uses FROM public.promo_codes WHERE id = 'a0000000-0000-0000-0000-0000000000c1'" | tr -d '[:space:]')
[ "$uses_after_replay" = "1" ] || fail "an idempotent replay moved current_uses to $uses_after_replay"
[ -z "$replay" ] || fail "an idempotent replay raised: $replay"

echo "ok - an exact replay of the winning claim is a no-op"

"${PSQL[@]}" -d postgres -c "DROP DATABASE IF EXISTS $DB" >/dev/null
