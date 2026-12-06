# GrabFood staging integration — implementation notes

Implemented 2 November 2026 on branch `feat/grabfood-staging-integration`
(worktree `/home/ubuntu/repos/madkrapow-grabfood`). This records what changed in
the POS code against the staging plan and the readiness audit. It is **not** a
record of a sandbox test: no staging database, portal credentials, Grab API or
production service was touched.

## What is implemented

### 1. Two independent OAuth directions

| Direction | Implementation |
|---|---|
| POS → Grab token | `lib/grabfood/auth.ts` posts the documented JSON body to `https://api.grab.com/grabid/v1/oauth2/token` with `food.partner_api`. Tokens are cached and concurrent callers share one in-flight request. A 401 clears the cache and retries once. |
| Grab → POS token | `POST /api/integrations/grabfood/oauth/token` validates the POS-issued client ID/secret (constant-time) and returns an HMAC-signed bearer token (`v1.<payload>.<sig>`) with `expires_in`. `lib/grabfood/partner-auth.ts` verifies signature, issuer, audience, expiry and scope. |
| Callback authentication | Every partner callback requires `Authorization: Bearer …`. HMAC over the raw body is enforced **only** when `GRABFOOD_WEBHOOK_HMAC_REQUIRED=true`; it never substitutes for OAuth. |

### Portal field mapping (Configurations → Partner configuration)

| Portal field | Value |
|---|---|
| Get menu endpoint | `https://<staging-host>/api/integrations/grabfood/merchant/menu` |
| Submit order endpoint | `https://<staging-host>/api/integrations/grabfood/webhooks/submit-order` |
| Push order state endpoint | `https://<staging-host>/api/integrations/grabfood/webhooks/order-state` |
| OAuth token endpoint | `https://<staging-host>/api/integrations/grabfood/oauth/token` |
| Menu Sync Webhook | `https://<staging-host>/api/integrations/grabfood/menu-sync-state` |
| Menu Event Webhook | `https://<staging-host>/api/integrations/grabfood/menu-event` |
| Push Grab menu endpoint | `https://<staging-host>/api/integrations/grabfood/pushGrabMenu` |
| Integration status endpoint | `https://<staging-host>/api/integrations/grabfood/pushIntegrationStatus` |
| OAuth scopes | `food.partner_api` |
| Partner client ID | POS-issued client ID (`GRABFOOD_PARTNER_CLIENT_ID`) |
| Partner client secret | POS-issued secret (`GRABFOOD_PARTNER_CLIENT_SECRET`) |
| Menu Structure | Selling-time based / new structure — not “Old Structure (Section Based Menu)” |
| Max Submit Order Retry Count | 3 retries (4 total attempts) unless the tooltip defines it as total attempts |

The **GrabFood Endpoints** card on the same page is read-only reference data. Its
`api.grab.com` and `partner-api.grab.com` URLs are Grab's endpoints; they do not
belong in the Partner configuration fields.

The **Partner client ID/secret** are not the Grab-issued pair used for outbound
calls. Generate a separate POS pair:

```bash
openssl rand -hex 16
openssl rand -base64 32 | tr -d '/+=' | cut -c1-32
```

Put the same pair in the portal and in the staging environment as
`GRABFOOD_PARTNER_CLIENT_ID` / `GRABFOOD_PARTNER_CLIENT_SECRET`.

### 2. Required partner endpoints

All paths are under `/api/integrations/grabfood`:

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/oauth/token` | Issue a POS bearer token to Grab. |
| `POST` | `/pushGrabMenu` | Receive a Grab menu export during activation; stored in `grabfood_menu_snapshots`. |
| `POST` | `/pushIntegrationStatus` | Persist `INACTIVE` / `SYNCING` / `ACTIVE` / `FAILED` and the Grab/POS store mapping. |
| `GET` | `/merchant/menu` | Return the full mapped POS menu. |
| `POST` | `/menu-sync-state` | Persist menu sync outcome/errors/job ID. |
| `POST` | `/menu-event` | Log the portal's Menu Event Webhook payload (shape not publicly documented). |
| `POST` | `/webhooks/submit-order` | Import initial orders; edits fail closed pending an authoritative ordering contract. |
| `PUT` | `/webhooks/order-state` | Push Order State (uppercase `state`); `POST` remains as an alias. |
| `POST` | `/activation` | Staff action: create the Grab self-serve activation journey and return its URL. |
| `POST` | `/menu/notification` | Staff action: ask Grab to pull the full menu. |

Cron routes (Bearer `CRON_SECRET`):

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/cron/grabfood/menu-restore` | Durable timed sold-out restoration. |
| `POST` | `/api/cron/grabfood/replay` | Re-drive crashed/failed integration events. |
| `POST` | `/api/cron/grabfood/reconcile` | MY-local reconciliation via List Orders (money + status). |

Both the replay and reconcile routes are scheduled from GitHub Actions
(`.github/workflows/grabfood-replay.yml`, every 10 min, and
`grabfood-reconcile.yml`, every 15 min). Unschedule them and the reliability
guarantees below do not hold: Grab retries a failed push a handful of times and
then stops.

### 3. Order contract corrections

- Items map through `items[].id` (Grab's documented partner item ID).
- Order state uses `state` (uppercase values); `toState` remains a legacy fallback.
- `ACCEPTED`, `DRIVER_ALLOCATED`, `DRIVER_ARRIVED` and `BILL_PAID` do not move
  the kitchen status. `COLLECTED` → `picked_up`, `DELIVERED`/`COMPLETED` →
  `delivered`, `CANCELLED`/`FAILED`/`REFUNDED` → `cancelled` when still
  cancellable. The chain is applied through the existing atomic guard.
- Outbound bodies now match the guide: `toState` on acceptance, `markStatus` on
  Mark Ready, `merchantID` + `cancelCode` on cancel, `newOrderReadyTime` on
  ready-time updates, `isPause` (+ optional `duration`) on pause.
- Manual acceptance is gated by `GRABFOOD_ACCEPTANCE_MODE=manual` **and** the
  order's `featureFlags.orderAcceptedType === "MANUAL"`. Automatic stores make
  no acceptance call on the webhook path.
- CASH orders create a `cash` payment with `pending` status; CASHLESS creates a
  `grabfood` payment with `succeeded`.
- `delivery_type` derives from `featureFlags.orderType` (`DineIn` → `dine_in`,
  `TakeAway` → `self_pickup`, otherwise `delivery`); `scheduledTime` sets
  `fulfillment_type = scheduled`.
- Promo arithmetic subtracts **only** `merchantFundPromo`. `basketPromo` is not
  subtracted because Grab's own example defines it as
  `grabFundPromo + merchantFundPromo`.

### 4. Reliability changes

- `integration_events` now carries `attempts`, `locked_until` and
  `next_attempt_at`. Processing claims a 60-second lease; a crash leaves the
  event replayable.
- Exact redeliveries use payload hashes. Edits return a retryable failure and remain in the event log for operator reconciliation: Grab has not yet supplied an authoritative edit revision, and hashes alone cannot order edits or distinguish A → B → A from a replay.
- Submit Order ACKs 2xx only after the canonical write. Unmapped items and DB
  errors return 5xx. An in-flight duplicate returns 503.
- Unknown order-state pushes return 503 so Grab retries; the replay cron is the
  POS-side equivalent.
- Raw customer-bearing payloads are redacted before persistence: phone numbers,
  addresses, coordinates and virtual-contact details are dropped; only the
  receiver name is retained.

### 5. Staff workflow

- The kitchen Mark Ready button now calls
  `/api/integrations/grabfood/orders/[id]/ready` when the order source is
  `grabfood`; other sources keep the admin status route.
- The admin status route also delegates `preparing → ready` for GrabFood orders
  to the same service.
- Mark Ready uses a durable per-order claim before the outbound call. Interrupted or timed-out claims require an operator to check Grab before an explicit retry; a delayed original request cannot be fenced by the POS.
- Cancellation goes through `cancelGrabOrder`: eligibility check, Grab call
  with merchant ID + cancel code, local mirror, audit event.

### 6. Menu

- `GET /merchant/menu` builds a selling-time menu from `categories`,
  `menu_items`, `channel_categories`, `channel_products` and modifier groups.
  Only mapped, active categories/items are emitted. Modifier IDs are the local
  modifier UUIDs, giving stable IDs for order callbacks.
- Modifier prices use the channel-specific override in `channel_modifiers`
  when present (migration 071) and fall back to `modifiers.price_delta_cents`
  otherwise. A NULL override means "same as the regular add-on price"; zero is
  a real price.
- Self pick-up prices live in `channel_products.pickup_price_cents` and
  `channel_modifiers.pickup_price_cents` (migration `20261127130000`). A NULL
  means the normal GrabFood price. Get Menu emits the override under Grab's
  Service Based Menu keys `SelfPickUp_OnDemand_GrabApp` and
  `SelfPickUp_OnDemand_StoreFront`; any service type not listed falls back to
  `price`. Apply this migration before deploying the code that selects the
  columns.
- Catalogue and mapping changes append a durable database event in the same
  transaction, including changes made directly through Supabase or the merchant
  API. A snooze expiry also schedules an event, so the restored state is pushed
  even when no restore flag was set. `/api/cron/grabfood/menu-refresh` claims
  pending events and calls `POST /partner/v1/merchant/menu/notification`.
  One claim leases every due event in a single statement and coalesces them into
  one notification, so a burst does not create a backlog; failed and interrupted
  attempts remain pending, and edits committed after the claim are never
  acknowledged by it. Notified events older than seven days are deleted on every
  run, including while the integration is paused. The GitHub Actions schedule
  runs every five minutes using `NEXT_PUBLIC_URL` and `CRON_SECRET` repository
  secrets; it never follows redirects and fails unless the handler reports
  `notified` or `skipped`, and annotates the run when the integration is
  disabled rather than treating it as an idle queue.
- Rollout order: apply the archival migration `20261126131000` first because
  the deployed Get Menu and storefront select `archived_at`; then the atomic
  binding RPC `20261126132000`, its lock-order follow-up
  `20261127100000`, and the menu write security migration `20261126140000`,
  then the Grab refresh queue `20261126130000`, then deploy the worker and
  enable the schedule. The integration's existing runtime switch must be
  enabled before it sends; after enabling it, run the worker once by hand to
  send the initial notification for the menu as it stands, because the queue
  only holds edits made after this migration.
  An accepted notification means Grab was asked to pull, not that Grab applied
  the menu; use the Grab menu trace to inspect upstream status. Existing manual
  and immediate notifications can duplicate a scheduled request, and retries
  can repeat a request after an ambiguous timeout.
- Deleting a category, item, modifier group or option in the web admin or the
  merchant app archives it (`archived_at`) instead of removing the row.
  Archived rows disappear from active menus, the storefront, POS, Get Menu and
  the admin editors, but channel mappings and historical order references keep
  their IDs so late Grab orders still resolve. Archiving a category archives its
  items; archiving a group archives its options and drops per-item bindings.
- Mapping changes (create/update/delete) also call the notification immediately;
  failure is returned as a warning because the local change is already saved.
- Admin catalogue changes that affect Get Menu — availability, item details,
  image, category/item ordering, sections, modifiers and item-option bindings —
  also call the notification endpoint. A failed notification shows a warning;
  the local save is never rolled back.
- Snoozes are always pushed as `UNAVAILABLE` + `maxStock: 0` and flagged with
  `channel_products.snooze_restore_required`. The restore cron pushes the
  recomputed state at expiry and only then clears the flag. This fixes the
  30-minute snooze that previously became `UNAVAILABLETODAY` (restored at
  Grab's next business day).
- Self-serve activation is exposed in the admin GrabFood page; the activation
  URL must be opened by a Grab Merchant Owner or Store Manager.

### 7. Reconciliation

`/api/cron/grabfood/reconcile` now:

- uses `merchantID` + `date` + `page` and pages until `more === false`;
- uses Malaysia-time day boundaries (UTC+8), not UTC;
- covers today and yesterday by default (`?date=` narrows it);
- compares subtotal, merchant-funded discount and net merchant total;
- reports missing-local, missing-on-Grab and field mismatches;
- **repairs status**: a local order still behind Grab's `orderState` is caught
  up through the same forward-only chain the Push Order State webhook uses
  (`applyGrabStateTransitions`). A lost callback therefore self-heals instead of
  stranding a ticket;
- refreshes `channel_orders.external_status` **forwards only**
  (`isGrabStateAhead`, `lib/grabfood/types.ts`). List Orders can answer from a
  cache up to 30 minutes old, so an older state must never overwrite a newer one
  a Push callback already recorded — that card is shown to staff. Cancellation is
  the exception: it always wins, and nothing un-terminates it;
- reports `stale_ready`: GrabFood orders in `ready` more than 60 minutes past
  Grab's own `maxOrderReadyTime`, each flagged `critical` past 180 minutes. The
  deadline is a *food-ready* time, not a rider assignment, so a busy night
  legitimately exceeds 60 minutes: the workflow warns for those and only fails
  the run on `critical` ones;
- honours `requireGrabFoodEnabled()`, the same kill switch the webhook and the
  replay cron use — a disabled integration does not read Grab or move orders;
- returns 409 in `GRABFOOD_ENV=staging` because Grab documents List Orders as
  unavailable there (override with `?force=1` for a deliberate probe).

The two workflows fail the run only on conditions a human must act on:
`missing_locally` (a Grab order that never landed — the outage class),
`status_conflicts`, and failed writes. Each `missing_locally` entry carries the
Grab short order number, state, order time and total, so the alert identifies
the order without opening the Grab merchant app. Money mismatches and
non-critical `stale_ready` tickets produce `::warning::` lines instead; the
replay workflow fails when any individual event ends in `status: "error"`,
since the route itself always reports `ok: true` for the run.

### Backfilling an order that never landed

`POST /api/cron/grabfood/backfill?orderID=<grab order ID>` (Bearer
`CRON_SECRET`) imports one order from Grab's record through the same
`apply_channel_order` path a Submit Order delivery uses, then walks its status
forward to Grab's `orderState`. It refuses to act when the order already exists
locally, when Grab does not return it, or when Grab returns it without items —
an order with no lines is worse than a visible gap. The import claims an
`integration_events` row (`external_event_id = backfill:<orderID>`) so the
audit trail matches a real delivery.

## Configuration

Add to the staging environment (see `.env.example`):

```
GRABFOOD_ENABLED=true
GRABFOOD_ENV=staging
GRABFOOD_CLIENT_ID=...            # Grab-issued
GRABFOOD_CLIENT_SECRET=...        # Grab-issued
GRABFOOD_MERCHANT_ID=...          # test store's Grab merchant ID
GRABFOOD_PARTNER_MERCHANT_ID=...  # POS outlet ID
GRABFOOD_PARTNER_CLIENT_ID=...    # POS-issued, given to Grab
GRABFOOD_PARTNER_CLIENT_SECRET=...
GRABFOOD_PARTNER_TOKEN_SECRET=... # optional, >=16 chars
GRABFOOD_ACCEPTANCE_MODE=auto     # or manual, matching the store
GRABFOOD_REQUEST_TIMEOUT_MS=8000
```

Register in the Grab portal: the token URL, the six callback URLs, and the
POS-issued client ID/secret. The OAuth client creation form has no redirect-URI
field; the activation URL is not an OAuth redirect URI.

## Database

`supabase/migrations/066_grabfood_staging_integration.sql` adds:

- `integration_events.attempts/locked_until/next_attempt_at`;
- `grabfood_integrations` (store mapping, activation URL, menu sync state);
- `grabfood_menu_snapshots` (Push Grab Menu exports);
- `channel_products.snooze_restore_required`;
- `apply_channel_order(JSONB)` (initial imports; edits are rejected pending an ordering contract);
- service-role/admin RLS policies for the new tables.

**Do not apply this to production.** Apply it to the dedicated staging
Supabase project only, after the staging project is provisioned.

## Verification performed

- `npx vitest run apps/web/src/lib/grabfood apps/web/src/app/api/integrations/grabfood` — 96 tests pass.
- `npx tsc --project apps/web/tsconfig.json --noEmit` — no errors.
- These are unit/contract tests with mocked Supabase and fetch. They do not
  prove Grab staging compatibility.

## Still required before a sandbox test

1. Create the staging OAuth client and store the Grab-issued client ID/secret;
   rotate the project HMAC secret that was shared in chat.
2. Provision the isolated staging app + Supabase project and apply migration
   066 there.
3. Create the Grab test store, record its Grab merchant ID and POS outlet ID,
   and register all callback URLs in the portal.
4. Confirm with Grab: HMAC requirement, manual/auto acceptance, exact callback
   URL fields, test-store credentials, Malaysian tax/promo settlement, and the
   production gate.
5. Run the Grab portal test cases, then the order lifecycle/failure tests in
   the plan. List Orders must be validated in the controlled production pilot.

## Deliberate limitations

- Get Menu emits one all-day selling time. The local catalogue has no
  channel-specific selling-time model yet; Grab accepts 1–20 selling times.
- Order item modifiers are resolved from local modifier IDs to readable names in `order_items.notes`; unknown IDs are rejected for mapping review.
- The replay cron re-drives events; it does not auto-repair a failed order that
  was partially written outside the RPC. The RPC is atomic, so that case should
  not occur.
- An event that never reached the database is unrecoverable from
  `integration_events` — on 2026-12-06 a 30-minute Supabase outage (Vercel
  returned 503/504 to every push for two orders) left no row at all. Status
  repair therefore comes from List Orders via the reconcile cron, not from the
  event log.
- Reconciliation compares merchant-food values, not payouts or commissions.
  Payout reconciliation is a separate production-pilot task.
