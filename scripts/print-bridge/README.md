# Print Bridge

Relays print jobs from Mad Krapow (Vercel-hosted) to a network thermal printer
(raw ESC/POS over TCP 9100) on the restaurant LAN. Vercel serverless cannot
reach a LAN printer and browsers cannot open raw TCP — this dependency-free
Node agent is the delivery path, mirroring how Hubbo POS prints from its device.

## Setup

1. Find the printer's LAN IP (printer self-test page or DHCP leases).
2. On an always-on machine in the same LAN (POS laptop, mini PC, Raspberry Pi),
   create env config:

```bash
APP_URL=https://your-app.vercel.app        # or http://localhost:3000 in dev
PRINT_BRIDGE_SECRET=<same value as the app's PRINT_BRIDGE_SECRET>
PRINTER_HOST=192.168.1.100
PRINTER_PORT=9100
BRIDGE_PORT=7420                           # localhost manual-print endpoint
POLL_MS=4000                               # auto-print poll interval (trading hours)
ACTIVE_HOURS=11-15,17-22                   # trading hours, local time (default shown)
IDLE_POLL_MS=60000                         # poll interval outside trading hours
BRIDGE_TIMEZONE=Asia/Kuala_Lumpur          # timezone ACTIVE_HOURS is read in
BRIDGE_TOKEN=optional-token                # require it on /print from pages
```

Trading hours keep the bridge from polling every `POLL_MS` around the clock:
24/7 sub-10s polling was the largest source of Supabase Data API load (~43k
no-op requests/day) while the restaurant was closed. Outside the windows the
bridge still polls, once a minute, so an order placed off-hours prints within
a minute. Set `ACTIVE_HOURS=off` to poll all day; a malformed value also falls
back to all-day polling (a typo must never stop printing). `GET /health`
reports `activeHours`, `timeZone` and the current `pollDelayMs`.

3. Run: `node scripts/print-bridge/print-bridge.mjs`
4. Health check: `curl http://127.0.0.1:7420/health`

## How it works

- **Auto-print** — the bridge polls `GET {APP_URL}/api/print/jobs/claim` every
  `POLL_MS`. The app leases rows from the durable `print_jobs` queue
  (60-second lease, `FOR UPDATE SKIP LOCKED`), renders
  ESC/POS bytes server-side, and returns the claimed jobs. The bridge prints
  each job and then calls `POST {APP_URL}/api/print/jobs/{job_id}/ack` with
  `{success:true}`; only then is the job marked printed. Job matrix: GrabFood
  orders print a kitchen docket + receipt; counter orders print a kitchen
  docket + receipt (cash receipts also kick the cash drawer via ESC p); a
  pending table-QR dine-in order prints the docket only. The GrabFood courier
  ticket stays a manual reprint.
- **Manual prints** — the `/pos` and admin kitchen pages POST to
  `http://127.0.0.1:{BRIDGE_PORT}/print {order_id, type}`; the bridge renders
  via `POST /api/print/jobs/render` (REPRINT watermark by default) and sends
  the bytes. Printer failures surface to the page immediately. Manual prints
  are not auto-claimed and are never acknowledged — nothing to ack. Chrome
  exempts `http://localhost` from mixed-content blocking, so this works from
  the HTTPS app.
- **Retries** — there is no local retry queue. If the printer fails, the
  bridge acks `{success:false, error}` and the server retries with backoff
  (15 s, 30 s, 60 s, 120 s; a fifth failure marks the job `failed`). A job
  whose ack never reaches the server is released when its 60-second lease
  expires and may print twice; a duplicate is preferable to a lost docket.

## Semantics / caveats

- A job is only `printed` after the bridge acknowledges a successful print.
  A printer outage leaves the job retryable instead of silently dropping it.
- If an ack fails after a successful print, the lease expires and the server
  may hand the same job out again — expect an occasional duplicate on network
  trouble, and reprint manually only when the docket is genuinely missing.
- Only one bridge should run against one app environment. The queue lease
  prevents two bridges from claiming the same row simultaneously, but two
  bridges sharing one printer will still produce two copies of different jobs.
- The bridge binds to `127.0.0.1` only — it is not reachable from the LAN.
- `PRINT_JOBS_V2=false` pauses auto-printing: the claim endpoint returns no
  jobs. Queued rows keep their claim window — 24 h for the bridge, 30 min for
  the merchant app — measured from `created_at`, so rows older than the window
  will **not** be claimed when the flag is turned back on. After a pause
  longer than the window, retry the stranded rows via the admin retry
  endpoint (`POST /api/print/jobs/<id>/retry`; `retry_print_job` resets
  `created_at`, making them claimable again). Manual reprints are unaffected.
