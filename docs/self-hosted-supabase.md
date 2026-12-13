# Self-hosted Supabase (production)

Since 2026-12-09 the production database, auth, storage and realtime run on a
self-hosted Supabase stack on an OCI box instead of the hosted project
(`oxtauhhixztusjlxcipo`, free micro), which stalled three times — the last one
for ~8 hours — because its data plane ran out of memory/disk-IO budget.

The hosted project is a **restore target only, not a live standby**. Its
database last matched production at the cutover; it may still receive writes
from app builds installed before the cutover (see [App wiring](#app-wiring)),
so its data is stale and must never be treated as current. To fail back, restore
the latest nightly dump into a fresh stack — never point clients at the hosted
database as it stands.

## Topology

| Piece | Where |
|---|---|
| Host | OCI A1.Flex, Ubuntu 26.04, 2 OCPU / 12 GB RAM / 145 GB disk, `ssh bakaris` |
| Stack | `~/supabase/docker` (official Supabase self-host compose) |
| Public API | `https://api.madkrapow.com` via Cloudflare Tunnel `3b8705d0-…` |
| Studio | `https://studio.madkrapow.com/project/default` |
| Backups | `~/backups/supabase/pg_backup.sh` + systemd timer `mk-pg-backup.timer` (copies in `scripts/backups/`) |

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

The script and its systemd units are versioned in `scripts/backups/`; the box
copies under `~/backups/supabase/` and `/etc/systemd/system/` are what actually
run. If you change one, change both (`scp scripts/backups/pg_backup.sh
bakaris:backups/supabase/pg_backup.sh`). This way a lost host does not lose the
backup tooling.

**Backups are monitored.** The nightly job alone used to fail silently, and the
off-site bucket lives in the free-tier hosted project, which can go dormant and
become unreachable if nothing touches it. `.github/workflows/uptime-monitor.yml`
therefore also lists `db-backups` every 5 minutes and fails (GitHub annotation +
optional Telegram, same channel as the DB probe) when the newest dump is older
than 30 hours. A user `systemd` timer is not enough on its own — check the
workflow's last run after any host change.

Restoring a cloud copy (idempotent; safe to re-run):

```bash
ssh bakaris
set -a && . ~/backups/.cloud.env && set +a
LATEST=$(basename "$(ls -t ~/backups/supabase/madkrapow-*.dump | head -1)")
curl -sS -o /tmp/restore.dump \
  "$CLOUD_SUPABASE_URL/storage/v1/object/db-backups/$LATEST" \
  -H "Authorization: Bearer $CLOUD_SERVICE_KEY" -H "apikey: $CLOUD_SERVICE_KEY"
pg_restore --list /tmp/restore.dump >/dev/null   # integrity check

# Drill: restore into a scratch database, never straight over production.
docker exec supabase-db dropdb -U postgres --if-exists restore_check
docker exec supabase-db createdb -U postgres restore_check
docker exec supabase-db psql -U postgres -d restore_check -q \
  -c 'create schema if not exists auth; create publication supabase_realtime;'
docker cp /tmp/restore.dump supabase-db:/tmp/restore.dump
docker exec supabase-db pg_restore -U postgres --schema=public \
  --no-owner --no-privileges -d restore_check /tmp/restore.dump
docker exec supabase-db psql -U postgres -d restore_check -tAc 'select count(*) from orders'
docker exec supabase-db dropdb -U postgres restore_check
```

A bare scratch database has no `auth.users` table or `auth.jwt()`/`auth.uid()`
functions, so the restore prints errors for those objects; it still restores all
`public` data (exit status stays 0). The `select count(*) from orders` line is
the real check — compare it with production.

`--no-privileges` also drops every function's `GRANT`s, so a `--no-privileges`
restore leaves all RPCs executable by `PUBLIC` (that is harmless inside a
throwaway drill database). Any restore that becomes production must run step 3
of [Disaster restore](#disaster-restore-host-lost) afterwards.

## Disaster restore (host lost)

The nightly dump is a **cluster-level** backup. Restore it into a fresh
self-hosted stack, not into a bare scratch DB and not into the hosted project's
existing database:

1. Stand up the same compose stack on new hardware (`docker compose up -d` runs
   the image's init, creating extensions, roles and the `auth`/`storage`
   schemas). Do not change `JWT_SECRET`, the JWT keys, or the anon/service keys
   — every installed app and session depends on them.
2. Restore as the superuser role `supabase_admin` (the `postgres` role cannot
   restore realtime functions or `vault` rows):
   ```bash
   docker cp <dump> supabase-db:/tmp/restore.dump
   docker exec supabase-db pg_restore -U supabase_admin --no-owner \
     --no-privileges -d postgres /tmp/restore.dump
   ```
3. Restore the ACLs — functions **and** tables. `pg_restore --no-privileges`
   does not carry `GRANT`s, so everything comes back with the stack's defaults
   instead of the least-privilege grants the migrations set:

   - Functions fall back to the Postgres default `EXECUTE` for `PUBLIC`, which
     makes every RPC (including the `SECURITY DEFINER` ones that bypass RLS)
     callable with the anon key.
   - Tables fall back to the image's default ACL — `GRANT ALL` to `anon`,
     `authenticated` and `service_role` for every table the restore created.
     RLS still gates rows, but `TRUNCATE` is a table privilege and is **not**
     filtered by RLS, and staff-only/service-only tables are writable again.

   Apply both files, then check them:
   ```bash
   for f in supabase/migrations/20261209190000_restore_function_execute_acls.sql \
            supabase/migrations/20261209230000_restore_table_privileges.sql; do
     ssh bakaris 'cd ~/supabase/docker && docker compose exec -T db sh -c \
       "PGPASSWORD=\$POSTGRES_PASSWORD psql -U postgres -d postgres -q \
        -v ON_ERROR_STOP=1 -f -"' < "$f"
   done
   ```
   ```bash
   docker exec supabase-db psql -U postgres -d postgres -tAc "
     select count(*),
            count(*) filter (where has_function_privilege('anon', p.oid, 'EXECUTE'))
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f';"
   # 78|12 on 2026-12-09 — the second number is the shared trigger/helper
   # functions only (update_updated_at_column, kl_today, is_admin_or_manager,
   # validate_admin_write, menu_items_slugify, ...). If it is anywhere near the
   # first number the ACLs were lost.

   docker exec supabase-db psql -U postgres -d postgres -tAc "
     select r,
            count(*) filter (where has_table_privilege(r, c.oid, 'SELECT')),
            count(*) filter (where has_table_privilege(r, c.oid, 'INSERT')),
            count(*) filter (where has_table_privilege(r, c.oid, 'UPDATE')),
            count(*) filter (where has_table_privilege(r, c.oid, 'DELETE')),
            count(*) filter (where has_table_privilege(r, c.oid, 'TRUNCATE'))
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      cross join unnest(array['anon','authenticated']) as r
      where n.nspname = 'public' and c.relkind = 'r'
      group by r order by r;"
   # anon|42|41|41|41|33 and authenticated|44|42|42|42|33 on 2026-12-09
   # (54 public tables). Anything near 54 across the board means the default
   # ACL came back.
   ```
   Quick end-to-end probe: an anon PostgREST read of `menu_items` must return
   rows and of `print_jobs` must answer `42501 permission denied`.
4. Rebuild the migration ledger. `pg_restore` cannot restore
   `supabase_migrations.schema_migrations` either (the CLI's own schema), so the
   stack comes up with no migration history at all — `supabase migration list`
   shows everything as unapplied and a later `db push` would re-run 100+ files.
   Rebuild it from the repo, which is the source of truth:
   ```bash
   ./scripts/ops/sync-migration-ledger.sh --apply   # 125 versions on 2026-12-09
   ./scripts/ops/sync-migration-ledger.sh --check   # exits 0 when repo == ledger
   ```
   The script creates the schema/table with the CLI's column shape and inserts
   one row per `supabase/migrations/*.sql` file (`on conflict do nothing`, so it
   is idempotent), and it refuses to run on duplicate or non-numeric versions.
5. Follow the [notification backlog check](../supabase/functions/notify-admin/README.md#scheduler-and-low-latency)
   before re-enabling worker access. The restored prompt trigger can wake the
   worker as soon as Vault is configured.
6. Point `api.madkrapow.com` at the new stack (Cloudflare Tunnel / DNS). This is
   the only way to keep already-installed apps working — every installed build
   has `https://api.madkrapow.com` baked in and ignores GitHub secrets. Editing
   `SUPABASE_URL_MOBILE`/`SUPABASE_URL_MERCHANT` only affects future builds;
   `NEXT_PUBLIC_SUPABASE_URL` on Vercel only takes effect after a redeploy.
7. Confirm `https://api.madkrapow.com/functions/v1/notify-admin` routes to the
   restored worker. Re-create `merchant_notification_worker_url` and
   `merchant_notification_worker_secret` in Vault because the original values
   were encrypted with the source stack's key. Re-run
   `supabase/functions/notify-admin/scheduler.sql` and confirm `select jobname, schedule from cron.job;`.
8. `curl -sS https://madkrapow.com/api/health/db` and log in to the merchant app
   before calling it done.

The hosted project can act as a target only for a `public`-schema restore; it
cannot receive this stack's `auth` schema or extensions, and restoring it
overwrites the stale snapshot kept for reference. Prefer a fresh stack, and
leave the hosted database untouched until the new stack is verified.

## Storage objects

The storage-api file backend keeps each object's content type and cache control
in filesystem **xattrs** on the data file, not in `storage.objects`:

```
user.supabase.content-type
user.supabase.cache-control
user.supabase.content-encoding
```

with the layout
`volumes/storage/stub/stub/<bucket>/<object-name>/<version-uuid>` under
`/home/ubuntu/supabase/docker`. A byte-only copy (rsync without `-X`, `scp`,
`docker cp`, or downloading from the hosted project and re-uploading the files)
drops the xattrs. The API then falls back to `application/octet-stream`, and
anything that validates content types chokes — Next.js's `/_next/image`
returns `400 INVALID_IMAGE_OPTIMIZE_REQUEST`, so remote logos and images render
broken even though the bytes are a perfectly valid PNG/JPEG.

Repair, after any storage migration (idempotent, reads `storage.objects` and
re-applies the metadata):

```bash
scp scripts/ops/backfill-storage-xattrs.py bakaris:/tmp/
ssh bakaris 'sudo python3 /tmp/backfill-storage-xattrs.py --dry-run'  # check paths
ssh bakaris 'sudo python3 /tmp/backfill-storage-xattrs.py'
```

Then purge the Cloudflare cache for the affected object URLs. Edge entries keep
serving the old `content-type`: the ETag is the content md5, which xattr edits
do not change, so revalidation answers `304` and Cloudflare refreshes the stale
entry indefinitely. Verify the origin first:

```bash
ssh bakaris "docker exec supabase-storage wget -qO- --server-response \
  http://127.0.0.1:5000/object/public/store-images/store/<file> 2>&1 >/dev/null \
  | grep -i content-type"   # must be image/png, not application/octet-stream
```

`next/image` also only fetches remote hosts listed in
`apps/web/next.config.ts` under `images.remotePatterns`. The cutover moved
storage to `api.madkrapow.com`, which has to be listed there or every optimized
storefront image fails with `400 INVALID_IMAGE_OPTIMIZE_REQUEST`.

## Incident runbook

Symptoms: `/api/health/db` returns 503, app requests hang, `cron.job_run_details`
fills with `job startup timeout`. Confirm:

```bash
docker exec supabase-db psql -U postgres -d postgres -c \
  "select status, count(*) from cron.job_run_details \
   where start_time > now() - interval '1 hour' group by 1;"
```

```bash
ssh bakaris
cd ~/supabase/docker
docker compose ps
docker compose restart db rest auth
curl -s https://madkrapow.com/api/health/db
```

If the box itself is the problem, follow [Disaster restore](#disaster-restore-host-lost).

## Updating

1. Take a backup (or wait for the nightly run).
2. Bump pinned image tags in `docker-compose.yml`, or refresh the compose files
   from `supabase/supabase` → `docker/`.
3. `docker compose pull && docker compose up -d`.

Migrations are applied by hand (`psql` over `ssh bakaris`), and a hand-applied
migration never writes `supabase_migrations.schema_migrations`. Run
`./scripts/ops/sync-migration-ledger.sh --apply` after each one so the ledger
keeps matching the repo; `--check` exits non-zero when it has drifted.

Postgres image bumps are the risky ones — the DB image only runs its migrations
on a fresh volume, so follow the release notes and rehearse on a scratch stack
first. Never change `JWT_SECRET`, the JWT keys, or the anon/service keys: every
session and every installed app build depends on them.

## Monitoring

- `apps/web/src/app/api/health/db/route.ts` — 5 s DB probe with a 5 s timeout,
  used by `.github/workflows/uptime-monitor.yml` every 5 minutes. The workflow is
  alert-only (GitHub annotations, optional Telegram); it must not restart the
  hosted project any more.
- The same workflow checks backup freshness (newest object in `db-backups` must
  be < 30 h old) using the `CLOUD_SUPABASE_URL` and
  `CLOUD_SUPABASE_SERVICE_ROLE_KEY` repository secrets.

## App wiring

- Vercel `apps/web`: `NEXT_PUBLIC_SUPABASE_URL=https://api.madkrapow.com`
  (Production + Preview); anon/service keys unchanged.
- GitHub secrets `SUPABASE_URL_MERCHANT` and `SUPABASE_URL_MOBILE` point at
  `https://api.madkrapow.com`; merchant v0.7.0+ and mobile v0.6.0+ are built
  against it.

### Auth configuration

Self-hosted GoTrue keeps its configuration in `~/supabase/docker/.env`, not in
the database — a rebuild or a restore from a dump does not bring it back:

- `SITE_URL`, `ADDITIONAL_REDIRECT_URLS`, `MAILER_URLPATHS_*` — redirect
  allowlist for email confirmation, magic links and OAuth.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_ADMIN_EMAIL`,
  `SMTP_SENDER_NAME` — Resend (`smtp.resend.com:587`). A missing or invalid
  password silently stops confirmation and recovery emails.
- `GOOGLE_CLIENT_ID`, `GOOGLE_SECRET`, `GOOGLE_ENABLED` — Google OAuth.
- `ENABLE_EMAIL_SIGNUP`, `ENABLE_EMAIL_AUTOCONFIRM`.

These values live in the password manager alongside `DASHBOARD_PASSWORD`. After
any auth container rebuild, confirm a signup email actually delivers before
assuming auth is healthy.

### Transactional email

The repo owns the branding for both email paths:

- **App mail** (order confirmations, delivery updates, admin alerts) is sent by
  `apps/web/src/lib/notifications/shipping-emails.ts` through the Resend HTTP
  API. It needs `RESEND_API_KEY` (and optionally `ADMIN_EMAIL`) in Vercel;
  `ADMIN_EMAIL` defaults to skipping admin alerts when unset.
- **Auth mail** (signup confirmation, recovery, invite, email change) is sent
  by the GoTrue container over Resend SMTP. The HTML is served from
  `apps/web/public/email-templates/` at `/email-templates/*.html` and is
  rendered by GoTrue with `{{ .ConfirmationURL }}`.

Self-hosted GoTrue does not read `supabase/config.toml`, and it fetches
templates over HTTP rather than from a mounted file — a path that does not
start with `http` is resolved against `SITE_URL`. Deploy the web app first and
confirm the files are live, then point auth at them with a compose override:

```bash
curl -fsS https://madkrapow.com/email-templates/confirmation.html >/dev/null

# on the box: ~/supabase/docker/docker-compose.override.yml
services:
  auth:
    environment:
      GOTRUE_MAILER_TEMPLATES_CONFIRMATION: /email-templates/confirmation.html
      GOTRUE_MAILER_SUBJECTS_CONFIRMATION: "Confirm your email — Mad Krapow"
      GOTRUE_MAILER_TEMPLATES_RECOVERY: /email-templates/recovery.html
      GOTRUE_MAILER_SUBJECTS_RECOVERY: "Reset your password — Mad Krapow"
      GOTRUE_MAILER_TEMPLATES_INVITE: /email-templates/invite.html
      GOTRUE_MAILER_SUBJECTS_INVITE: "You're invited to Mad Krapow"
      GOTRUE_MAILER_TEMPLATES_EMAIL_CHANGE: /email-templates/email_change.html
      GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE: "Confirm your new email — Mad Krapow"

docker compose up -d auth
```

GoTrue re-fetches each template every ten minutes, so a later copy change only
needs a web deploy — no auth restart. An unreachable template URL makes GoTrue
fall back to its built-in plain-text email, so verify the URLs before
restarting auth. `supabase/config.toml` keeps the same files wired for local
`supabase start` development.

Smoke test after deploying: request a password reset from the sign-in page and
confirm the message arrives branded in both a light and a dark client. Then
place a test order and pay with a Stripe test card; the confirmation email is
sent from the payment finaliser on the `pending -> preparing` transition only,
so a webhook retry never duplicates it. Resend API keys in this stack are
send-only, so delivery history has to be checked in the Resend dashboard.

## Local database access (MCP / psql)

The hosted project (`oxtauhhixztusjlxcipo`) is a cold standby. Agents and local
tooling must query production through `bakaris`, not through the hosted
management API — the self-hosted compose stack exposes no Management API, so
`mcp.supabase.com` tools cannot see this database.

- `~/.local/bin/bakaris-pg-tunnel` (launchd label
  `com.madkrapow.pg-tunnel`) resolves the `supabase-db` container IP over SSH
  and forwards `127.0.0.1:5433` to it. It re-resolves every 60 s, so a
  `docker compose up -d` that changes the container IP recovers on its own.
  Logs: `~/Library/Logs/bakaris-pg-tunnel.log`.
- Do not point the tunnel at Supavisor (`5432`/`6543`): the transaction pooler
  requires tenant-suffixed usernames (`<user>.<tenant-id>`) and has no session
  state, which breaks migrations and sessions. Use the direct container port.
- Roles (create as `supabase_admin`; passwords live only in the local Magpie
  config, not in this repo):

  ```sql
  create role mcp_ro login password '<password>' bypassrls;
  alter role mcp_ro set default_transaction_read_only = on;
  grant pg_read_all_data, pg_monitor to mcp_ro;
  grant connect on database postgres to mcp_ro;

  create role mcp_rw login password '<password>' bypassrls;
  grant pg_read_all_data, pg_write_all_data, pg_monitor to mcp_rw;
  grant postgres to mcp_rw;   -- migrations alter objects owned by postgres
  grant connect on database postgres to mcp_rw;
  ```

  `BYPASSRLS` is deliberate: support/debug queries need to see every row, and
  the roles are only reachable through the SSH tunnel.
- Magpie entries (`~/.config/magpie/library.json`, stdio, `agents: ["claude"]`):
  `postgres-madkrapow` (restricted) runs as `mcp_ro`; `postgres-madkrapow-rw`
  (unrestricted) runs as `mcp_rw`. Both execute
  `~/.local/bin/postgres-mcp` against `127.0.0.1:5433`.
- Install the server from the pinned commit, not PyPI: published releases pin
  `pglast==7.2.0`, which does not exist, so `uvx postgres-mcp` silently falls
  back to a 0.1.0 query-only server.

  ```bash
  uv tool install --python 3.13 \
    'git+https://github.com/crystaldba/postgres-mcp@03c9b31684c178dff0a4139811626411083cebf6'
  ```

- Keep the hosted MCP entry with `read_only=true` so an agent cannot write to
  the standby by mistake.
- `apps/web/.env.local` uses
  `NEXT_PUBLIC_SUPABASE_URL=https://api.madkrapow.com`; the existing
  `sb_publishable_` key is accepted by the self-hosted gateway.
