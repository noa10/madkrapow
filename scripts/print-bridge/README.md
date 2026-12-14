# Print Bridge

Relays online jobs from Mad Krapow or locally captured offline POS jobs to a network thermal printer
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
4. Health check (loopback by default): `curl http://127.0.0.1:7420/health`

### Enable offline POS printing

The offline POS stores the sale and its print intent on the station before it
sends the receipt or kitchen docket snapshot to the bridge. The bridge renders
that snapshot itself. It does not contact the store's cloud API to print.
Enable the second printing path only on a provisioned station:

```bash
OFFLINE_PRINT_SPOOL_DIR=/absolute/local/private/print-spool
OFFLINE_PRINT_TOKEN=<separate random station secret, at least 16 characters>
OFFLINE_PRINT_STORE_NAME="Mad Krapow"      # optional, printed on offline jobs
OFFLINE_PRINT_PAPER_COLUMNS=32             # optional: 32, 42 or 48
```

- Keep the offline token separate from the server's `PRINT_BRIDGE_SECRET` and
  the legacy `BRIDGE_TOKEN`. Do not put it in `NEXT_PUBLIC_*` variables or ship it
  in the public site bundle. Provision it on each authorized POS station.
- Use a durable local disk that retains the spool across process restarts, not
  a shared folder, RAM disk or disposable container mount. One running bridge
  owns a spool directory. Keep it private, avoid deleting it while POS sales
  may have unresolved print attempts, and keep the printer reachable on the
  restaurant LAN during the internet outage. A power cut or LAN failure still
  needs a manual fallback.
- On the same machine keep the default `BRIDGE_HOST=127.0.0.1`. For an explicitly
  controlled LAN installation, `BRIDGE_HOST` can name one private IPv4 address
  on the bridge. Do not publish/forward the port or permit access from guest
  Wi-Fi. In this mode only the offline path and authenticated health check
  are exposed to POS clients; legacy manual `/print` remains loopback-only.
  A browser may require Local Network Access permission or block private HTTP
  from a public HTTPS origin. Test on the actual station; use loopback or an
  approved trusted HTTPS configuration rather than weakening browser security.
- Browser requests accept the exact origin of `APP_URL` by default. Use
  `BRIDGE_ALLOWED_ORIGINS` for explicitly trusted additional origins (a
  comma-separated list, no wildcard). A caller without an Origin still
  requires the offline bearer. Protect the station and LAN accordingly.
- Update the bridge before enabling POS order instructions. The optional
  `order_note` field (up to 500 characters) in the offline snapshot is
  printed on both slips, separate from each dish's `item_note`. It is
  part of the saved fingerprint; a change on retry is a conflict. Blank
  or omitted instructions preserve older tickets' fingerprints.
- `POST /offline-print` accepts a structured cash sale snapshot, a
  `transaction_id` UUID and either `receipt` or `kitchen_docket`. Repeating the
  same transaction and type reads the outcome rather than sending another
  printer job. Use `GET /offline-print/status?transaction_id=…&type=…` with
  the same bearer after a lost response. A different snapshot under the same
  identity is an error, not another print. The spool records identities,
  hashes and outcomes, not a second copy of the receipt data.
- `sent` means the TCP transfer drained, not that the paper physically came
  out. `failed` indicates a known pre-send failure. `uncertain` means the
  bridge could not prove whether bytes already went to the printer; `sending`
  means a review is premature. Only reprint deliberately after inspecting the
  printer. The POS sends `reprint: true` with a newly generated `recovery_id`
  UUID; preserve that ID if the response is lost. If checking that reprint
  attempt separately, append `&recovery_id=…` to the status request.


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
- **Retries** — for a cloud-queued job, a failure proven to happen before the
  socket writes is retried with backoff (15 s, 30 s, 60 s, 120 s; a fifth
  failure marks the job `failed`). A failure after writing may have started,
  or a lost acknowledgement after a lease, is parked for staff review with
  an uncertain-outcome marker; it is never automatically reissued.

## Semantics / caveats

- The bridge never promises exactly-once physical paper output; it avoids
  blind retries when an existing attempt might have printed. A successful
  cloud acknowledgement means bytes were sent, not paper sensor feedback.
- In the order's **Print jobs** panel, **Confirm paper printed** closes an
  uncertain job after staff find the original; **Reprint after checking**
  requeues only after an explicit confirmation. A stale review cannot affect
  a newer attempt. If still unsure, leave the job parked; neither a generic
  retry nor the lease sweep sends it again.
- Only one bridge should run against one app environment. The queue lease
  prevents two bridges from claiming the same row simultaneously, but two
  bridges sharing one printer will still produce two copies of different jobs.
- The bridge is loopback-only by default; see the offline setup above for the explicit LAN option.
- `PRINT_JOBS_V2=false` pauses auto-printing: the claim endpoint returns no
  jobs. Queued rows keep their claim window — 24 h for the bridge, 30 min for
  the merchant app — measured from `created_at`, so rows older than the window
  will **not** be claimed when the flag is turned back on. After a pause
  longer than the window, retry the stranded rows via the admin retry
  endpoint (`POST /api/print/jobs/<id>/retry`; `retry_print_job` resets
  `created_at`, making them claimable again). Manual reprints are unaffected.
