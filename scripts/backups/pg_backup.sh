#!/usr/bin/env bash
# Nightly logical backup of the self-hosted Supabase Postgres.
# Keeps 14 daily + 8 weekly custom-format dumps, verifies each dump parses,
# and copies each daily dump to a private bucket on the hosted Supabase project.
#
# Versioned copy. The box runs /home/ubuntu/backups/supabase/pg_backup.sh; keep
# the two identical (scp this file after editing it).
set -euo pipefail
DIR="$HOME/backups/supabase"
STAMP=$(date -u +%Y%m%d-%H%M%S)
DAY=$(date -u +%u)
OUT="$DIR/madkrapow-$STAMP.dump"
LOG="$DIR/backup.log"

docker exec supabase-db pg_dump -U postgres -d postgres -Fc -f /tmp/mk.dump
docker cp supabase-db:/tmp/mk.dump "$OUT"
docker exec supabase-db rm -f /tmp/mk.dump
pg_restore --list "$OUT" > /dev/null
echo "$(date -u +%FT%TZ) ok $(stat -c%s "$OUT") bytes $OUT" >> "$LOG"

# weekly snapshot on Fridays
if [ "$DAY" = "5" ]; then
  cp "$OUT" "$DIR/weekly-$(date -u +%G-W%V).dump"
fi

# off-site copy to the hosted Supabase project (private db-backups bucket)
if [ -f "$HOME/backups/.cloud.env" ]; then
  # shellcheck disable=SC1091
  . "$HOME/backups/.cloud.env"
  NAME=$(basename "$OUT")
  CODE=$(curl -sS -o /tmp/mk_upload.json -w '%{http_code}' --max-time 300 \
    -X POST "$CLOUD_SUPABASE_URL/storage/v1/object/db-backups/$NAME" \
    -H "Authorization: Bearer $CLOUD_SERVICE_KEY" \
    -H "apikey: $CLOUD_SERVICE_KEY" \
    -H "Content-Type: application/octet-stream" \
    --data-binary @"$OUT")
  if [ "$CODE" = "200" ] || [ "$CODE" = "201" ]; then
    echo "$(date -u +%FT%TZ) offsite ok $NAME" >> "$LOG"
  else
    echo "$(date -u +%FT%TZ) offsite FAILED http=$CODE $(cat /tmp/mk_upload.json)" >> "$LOG"
  fi

  # prune off-site dumps older than 14 days
  curl -sS --max-time 60 -o /tmp/mk_list.json -X POST \
    "$CLOUD_SUPABASE_URL/storage/v1/object/list/db-backups" \
    -H "Authorization: Bearer $CLOUD_SERVICE_KEY" \
    -H "apikey: $CLOUD_SERVICE_KEY" \
    -H "Content-Type: application/json" \
    -d '{"prefix":"","limit":200}' || true
  python3 - <<'PY' > /tmp/mk_old.txt || true
import json, datetime
try:
    data = json.load(open('/tmp/mk_list.json'))
except Exception:
    raise SystemExit(0)
cut = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=14)
for o in data:
    n = o.get('name', '')
    try:
        t = datetime.datetime.strptime(n[10:25], '%Y%m%d-%H%M%S').replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        continue
    if t < cut:
        print(n)
PY
  while IFS= read -r OLD; do
    [ -n "$OLD" ] || continue
    curl -sS -o /dev/null --max-time 60 -X DELETE \
      "$CLOUD_SUPABASE_URL/storage/v1/object/db-backups" \
      -H "Authorization: Bearer $CLOUD_SERVICE_KEY" \
      -H "apikey: $CLOUD_SERVICE_KEY" \
      -H "Content-Type: application/json" \
      -d "{\"prefixes\":[\"$OLD\"]}" && echo "$(date -u +%FT%TZ) offsite pruned $OLD" >> "$LOG"
  done < /tmp/mk_old.txt
fi

# retention: 14 daily, 8 weekly (local)
find "$DIR" -maxdepth 1 -name 'madkrapow-*.dump' -mtime +14 -delete
find "$DIR" -maxdepth 1 -name 'weekly-*.dump' -printf '%T@ %p\n' | sort -rn | tail -n +9 | cut -d' ' -f2- | xargs -r rm -f
