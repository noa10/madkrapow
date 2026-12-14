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

### Restore drill

Run `bash scripts/verify-pos-offline-restore.sh` from the repository root with
a **local** Docker engine and an already cached `postgres:17-alpine`. It creates
a network-disabled, disposable server with synthetic staff, storage and sales;
it accepts neither a backup path nor a database URL. It exercises a pre-upgrade
restore, all four POS migrations, a second restore without privileges, refusal
of the old permission procedure, two repair passes and two keyed replays.
Compare orders, payments, event logs, print states and MYT totals, not just the
order count. Fast permission regressions run in CI under
`npm test -- scripts/pos-restore-permissions.test.mjs`.

That drill does **not** prove that the current backup is recoverable. For an
approved recovery exercise, retrieve the chosen archive using the backup
operator's credentials into a private directory on an **isolated** restore
host. Record its version, timestamp and checksum. `pg_restore --list` checks the
archive catalogue only. Restore the full database on a matching stack and
verify steps 1–4 below before comparing the restored ledger, known sales,
payment totals, print queue and operator decisions to the source snapshot.
Do not use a partial public-schema restore or ignore missing dependencies.
A database dump does not recover printer spools, unsynced devices, secrets or
storage object bytes; retain and test those separately.

For an approved off-site retrieval, choose the exact object name from the
backup log or bucket inventory, not a date guessed from local files. On the
trusted recovery host, with backup credentials supplied separately:

```bash
set -euo pipefail
umask 077
: "${ARCHIVE_NAME:?Select the approved daily dump}"
[[ "$ARCHIVE_NAME" =~ ^madkrapow-[0-9]{8}-[0-9]{6}\.dump$ ]] || exit 1
RESTORE_ARCHIVE="$(mktemp -d)/$ARCHIVE_NAME"
curl --fail --silent --show-error --max-time 300 -o "$RESTORE_ARCHIVE" \
  "$CLOUD_SUPABASE_URL/storage/v1/object/db-backups/$ARCHIVE_NAME" \
  -H "Authorization: Bearer $CLOUD_SERVICE_KEY" -H "apikey: $CLOUD_SERVICE_KEY"
pg_restore --list "$RESTORE_ARCHIVE" >/dev/null
```

## Disaster restore (host lost)

The nightly `pg_dump` is a logical backup of one database, not the cluster's
roles or global configuration. Keep API access, workers, print consumers,
schedulers and register sync **off** until reconciliation and sign-off.
Use a new, isolated stack, never the live database or the hosted standby.

1. Prepare the matching stack's roles, extensions and managed schemas. Use the
   original trusted JWT configuration. Identify the archive's actual schema
   version and check out the corresponding release. Verify the restore host,
   Docker context and container by hand before running any commands. Keep any
   archive and credential files outside the repository.
2. As `supabase_admin`, restore to the isolated container only. Review existing
   bootstrap objects first: if they conflict, stop and prepare a compatible
   target instead of discarding errors.

   ```bash
   set -euo pipefail
   : "${RESTORE_DB_CONTAINER:?Name the isolated replacement container}"
   : "${RESTORE_ARCHIVE:?Path to the validated archive}"
   docker exec -i "$RESTORE_DB_CONTAINER" pg_restore -U supabase_admin \
     --exit-on-error --no-owner --no-privileges -d postgres < "$RESTORE_ARCHIVE"
   ```

3. **Repair permissions before reconnecting clients.** A restore with
   `--no-privileges` can reintroduce permissive defaults. The December 9 scripts
   alone do not cover offline POS. For a **post-upgrade** dump, run the following
   in Bash from the repo root. For a **pre-upgrade** dump, first restore the
   permissions appropriate to that older release, then apply the missing
   [migrations in order](runbooks/offline-pos.md#rollout-and-rollback) on the
   isolated target. Never rerun the original table/trigger migrations over an
   already upgraded database. Do not enable a queued register against an older API.

   ```bash
   set -euo pipefail
   : "${RESTORE_DB_CONTAINER:?Name the isolated replacement container}"
   restore_psql() {
     docker exec -i "$RESTORE_DB_CONTAINER" psql -X -v ON_ERROR_STOP=1 \
       -U supabase_admin -d postgres -f -
   }
   # A missing file ends the pipe without COMMIT. A SQL error aborts psql.
   {
     echo 'BEGIN;'
     for f in supabase/migrations/20261209190000_restore_function_execute_acls.sql \
              supabase/migrations/20261209230000_restore_table_privileges.sql \
              supabase/migrations/20261214100000_pos_restore_permissions.sql \
              scripts/backups/verify_pos_permissions.sql; do
       cat "$f" || exit 1
       echo
     done
     echo 'COMMIT;'
   } | restore_psql
   # Reconnect and check the committed state without changing it.
   restore_psql < scripts/backups/verify_pos_permissions.sql
   ```

   The [POS verifier](../scripts/backups/verify_pos_permissions.sql) fails on
   missing objects, unintended grants, missing privileges or mismatched role,
   row-security, invoker or trigger settings. The POS write functions are
   service-only; the local print trigger has no direct API grants. Only the
   service role can read the transaction ledger. Staff reports retain
   authenticated SELECT/EXECUTE through existing row policies. The verifier is
   scoped to POS, not a substitute for reviewing all other grants and services.
   On **any** failure, keep the target isolated. Check the archive version,
   ownership, role memberships and object-specific grants. Reconcile unexpected
   roles explicitly; do not disable RLS or grant broad access to pass the gate.
4. Compare the restored migration ledger with the exact schema versions
   **actually present**. If it is missing, rebuild it only from a matching
   release and only against the verified replacement host. Check the target
   explicitly: the [ledger helper](../scripts/ops/sync-migration-ledger.sh)
   otherwise defaults to a configured remote host. Do not mark newer files
   applied just because they exist in the checkout. Reconcile any sales recorded
   after the snapshot and preserve unsynced stations and spools until each
   transaction and uncertain print is accounted for.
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
