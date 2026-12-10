#!/usr/bin/env bash
# Rebuild supabase_migrations.schema_migrations from supabase/migrations/*.sql.
#
# The 2026-12-09 OCI restore used `pg_restore`, which does not carry the
# Supabase CLI's migration ledger, so `supabase migration list` / `db push` saw
# an empty history and every migration looked unapplied (a `db push` would have
# re-run all of them). This script re-creates the ledger from the migration
# filenames — git is the source of truth — and records every version that has
# already been applied, including the ones applied by hand with psql.
#
# Re-run it after applying any migration by hand. Re-running is idempotent:
# rows are only inserted for versions the ledger does not have yet.
#
# Usage:
#   scripts/ops/sync-migration-ledger.sh            # print the SQL
#   scripts/ops/sync-migration-ledger.sh --apply    # apply it to production
#   scripts/ops/sync-migration-ledger.sh --check    # compare repo vs production
#
# SSH_HOST overrides the host that runs the database (default: bakaris).

set -euo pipefail

cd "$(dirname "$0")/../.."

SSH_HOST=${SSH_HOST:-bakaris}
MIGRATIONS_DIR=supabase/migrations

shopt -s nullglob
files=("$MIGRATIONS_DIR"/*.sql)
if [ ${#files[@]} -eq 0 ]; then
  echo "no migrations found in $MIGRATIONS_DIR" >&2
  exit 1
fi

versions=()
names=()
for file in "${files[@]}"; do
  base=$(basename "$file" .sql)
  case $base in
    *_*) version=${base%%_*}; name=${base#*_} ;;
    *)   version=$base;       name=$base ;;
  esac
  if ! [[ $version =~ ^[0-9]+$ ]]; then
    echo "migration without a numeric version prefix: $file" >&2
    exit 1
  fi
  versions+=("$version")
  names+=("$name")
done

duplicates=$(printf '%s\n' "${versions[@]}" | sort | uniq -d)
if [ -n "$duplicates" ]; then
  echo "duplicate migration versions (the ledger key cannot hold both):" >&2
  echo "$duplicates" >&2
  exit 1
fi

build_sql() {
  cat <<'SQL'
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[],
  name text,
  created_by text,
  idempotency_key text,
  rollback text[]
);
revoke all on supabase_migrations.schema_migrations from anon, authenticated;
insert into supabase_migrations.schema_migrations (version, name, created_by) values
SQL

  local i sep last=$((${#versions[@]} - 1))
  for i in "${!versions[@]}"; do
    local name=${names[$i]//\'/\'\'}
    sep=','
    [ "$i" -eq "$last" ] && sep=''
    printf "  ('%s', '%s', 'repo-backfill')%s\n" "${versions[$i]}" "$name" "$sep"
  done

  cat <<'SQL'
on conflict (version) do nothing;
select count(*) as ledger_rows from supabase_migrations.schema_migrations;
SQL
}

# Runs stdin SQL against the production database and prints psql's output.
remote_psql() {
  ssh "$SSH_HOST" 'cd ~/supabase/docker && docker compose exec -T db sh -c "PGPASSWORD=\$POSTGRES_PASSWORD psql -U postgres -d postgres -qtA -v ON_ERROR_STOP=1 -f -"'
}

case ${1:---print} in
  --print | "")
    build_sql
    ;;
  --apply)
    echo "applying ${#versions[@]} versions to $SSH_HOST" >&2
    build_sql | remote_psql
    ;;
  --check)
    repo_versions=$(printf '%s\n' "${versions[@]}" | sort)
    ledger_versions=$(printf 'select version from supabase_migrations.schema_migrations order by 1;\n' | remote_psql 2>/dev/null) || {
      echo "cannot read supabase_migrations.schema_migrations on $SSH_HOST (ledger missing? run --apply)" >&2
      exit 1
    }
    if [ -z "$ledger_versions" ]; then
      echo "ledger is empty on $SSH_HOST — run --apply" >&2
      exit 1
    fi
    ledger_versions=$(printf '%s\n' "$ledger_versions" | sort)

    missing=$(comm -23 <(printf '%s\n' "$repo_versions") <(printf '%s\n' "$ledger_versions"))
    extra=$(comm -13 <(printf '%s\n' "$repo_versions") <(printf '%s\n' "$ledger_versions"))

    printf 'repo files:      %s\nledger rows:     %s\n' \
      "${#versions[@]}" "$(printf '%s\n' "$ledger_versions" | grep -c .)"
    if [ -n "$missing" ]; then
      printf '\napplied in the repo but NOT in the ledger (run --apply):\n%s\n' "$missing"
    fi
    if [ -n "$extra" ]; then
      printf '\nin the ledger but no matching file (renamed or deleted):\n%s\n' "$extra"
    fi
    [ -z "$missing" ] && [ -z "$extra" ]
    ;;
  *)
    echo "usage: $0 [--print|--apply|--check]" >&2
    exit 64
    ;;
esac
