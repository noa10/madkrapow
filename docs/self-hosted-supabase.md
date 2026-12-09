# Self-hosted Supabase (production)

Since 2026-12-09 the production database, auth, storage and realtime run on a
self-hosted Supabase stack on an OCI box instead of the hosted project
(`oxtauhhixztusjlxcipo`, free micro), which stalled three times — the last one
for ~8 hours — because its data plane ran out of memory/disk-IO budget.

The hosted project is kept as a **cold standby**: its database is frozen at the
cutover and is not written to. A restore-ready dump of production is uploaded to
its private Storage bucket every night.

## Topology

| Piece | Where |
|---|---|
| Host | OCI A1.Flex, Ubuntu 26.04, 2 OCPU / 12 GB RAM / 145 GB disk, `ssh bakaris` |
| Stack | `~/supabase/docker` (official Supabase self-host compose) |
| Public API | `https://api.madkrapow.com` via Cloudflare Tunnel `3b8705d0-…` |
| Studio | `https://studio.madkrapow.com/project/default` |
| Backups | `~/backups/supabase/pg_backup.sh` + systemd timer `mk-pg-backup.timer` |

Only the Cloudflare tunnel is exposed; Postgres/pooler/Envoy ports are closed in
the OCI security list (verified unreachable from the internet).

Pinned images: db `supabase/postgres:17.6.1.136`, auth `v2.199.0`, rest
`v14.18`, realtime `v2.177.1`, storage `v1.98.7`, imgproxy `v4.0.25`, meta
`v0.100.1`, studio `2026.11.30`, edge-runtime `v1.79.2`, supavisor `2.10.2`,
envoy `v1.39.6`.

## Access

Studio is protected by **HTTP Basic auth enforced by Envoy**, not by Studio
itself. Credentials are `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` in
`~/supabase/docker/.env` (also saved in the password manager — never in this
repo).

To rotate the password:

```bash
ssh bakaris
cd ~/supabase/docker
# edit DASHBOARD_PASSWORD in .env
docker compose up -d api-gw     # recreates Envoy and applies the new password
```

Recreating only the `studio` container is not enough — Envoy holds the
credentials and will keep accepting the old password.

## Daily backups

`mk-pg-backup.timer` runs `pg_backup.sh` daily at 19:00 UTC (03:00 MYT):

1. `pg_dump -Fc` inside `supabase-db`, copied out and validated with
   `pg_restore --list`.
2. 14 daily dumps + 8 weekly (Friday) snapshots kept locally.
3. Each daily dump is uploaded to the hosted project's private Storage bucket
   `db-backups` (`~/backups/.cloud.env`, mode 600, holds the URL + service key),
   and cloud copies older than 14 days are pruned.

Restoring a cloud copy:

```bash
ssh bakaris
set -a && . ~/backups/.cloud.env && set +a
curl -sS -o /tmp/restore.dump \
  "$CLOUD_SUPABASE_URL/storage/v1/object/db-backups/<file>.dump" \
  -H "Authorization: Bearer $CLOUD_SERVICE_KEY" -H "apikey: $CLOUD_SERVICE_KEY"
pg_restore --list /tmp/restore.dump >/dev/null   # integrity check
# restore into a scratch database, never straight over production:
docker exec -i supabase-db createdb -U postgres restore_check
docker cp /tmp/restore.dump supabase-db:/tmp/restore.dump
docker exec supabase-db pg_restore -U postgres -d restore_check /tmp/restore.dump
```

## Incident runbook

Symptoms: `/api/health/db` returns 503, app requests hang, `cron.job_run_details`
fills with `job startup timeout`.

```bash
ssh bakaris
cd ~/supabase/docker
docker compose ps
docker compose restart db rest auth
curl -s https://madkrapow.com/api/health/db
```

If the box itself is the problem, the hosted project plus the latest dump in
`db-backups` is the fallback: restore the dump into a fresh project, point
`NEXT_PUBLIC_SUPABASE_URL` and the mobile/merchant secrets at it, redeploy.

## Updating

1. Take a backup (or wait for the nightly run).
2. Bump pinned image tags in `docker-compose.yml`, or refresh the compose files
   from `supabase/supabase` → `docker/`.
3. `docker compose pull && docker compose up -d`.

Postgres image bumps are the risky ones — the DB image only runs its migrations
on a fresh volume, so follow the release notes and rehearse on a scratch stack
first. Never change `JWT_SECRET`, the JWT keys, or the anon/service keys: every
session and every installed app build depends on them.

## Monitoring

- `apps/web/src/app/api/health/db/route.ts` — 5 s DB probe with a 5 s timeout,
  used by `.github/workflows/uptime-monitor.yml` every 5 minutes. The workflow is
  alert-only (GitHub annotations, optional Telegram); it must not restart the
  hosted project any more.

## App wiring

- Vercel `apps/web`: `NEXT_PUBLIC_SUPABASE_URL=https://api.madkrapow.com`
  (Production + Preview); anon/service keys unchanged.
- GitHub secrets `SUPABASE_URL_MERCHANT` and `SUPABASE_URL_MOBILE` point at
  `https://api.madkrapow.com`; merchant v0.7.0+ and mobile v0.6.0+ are built
  against it. Older installed builds still write to the hosted standby.
