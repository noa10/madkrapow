# Merchant + Web Admin Order Reliability Plan

**Status:** Implemented on this branch — pending migration and flag rollout
**Date:** 2026-12-02
**Branch:** `fix/merchant-order-reliability`
**Base:** `origin/master` @ `9140730`
**Scope:** Merchant Flutter app, web admin order surfaces, print bridge, and the Supabase/PostgREST paths they share.

## Implementation status

Merged into this branch:

- Durable `print_jobs` queue with lease/ack, legacy-marker sync, bridge ack, merchant auto-print ack, and `PRINT_JOBS_V2` rollback flag.
- Shared `get_order_detail` RPC used by the merchant app and web admin; detail polling reduced to a visible 20-second fallback.
- Status mutations: 10-second client timeout, 401-only session refresh, optimistic in-flight button, server `request_id`, and web-admin timeout/request-id support.
- POS `get_pos_menu` RPC with a five-minute repository cache and realtime invalidation; merchant order-list 30-second visible-tab fallback.
- Web-admin print status card with Retry, plus a visible-tab polling fallback and Live/Reconnecting indicator.

Rollout still required: apply migrations `20261202090000` through `20261202093000`, deploy the web API, upgrade the bridge and merchant app, then set `PRINT_JOBS_V2=true`. The flag defaults off, so the legacy print path remains active until the rollout is verified.


## 1. Problem statement

Merchant staff report four related symptoms:

- Order detail is slow to open and refreshes too often.
- Status buttons sometimes hang or appear to do nothing.
- The POS menu is slow to load.
- Printing a GrabFood order is slow and sometimes never happens.

These are not one bottleneck. They are four separate reliability problems:

1. **Order detail makes six sequential reads** and repeats them every five seconds.
2. **Status mutations have no client timeout on the merchant app**, refresh the auth session on every call, and the detail button has no in-flight or optimistic state.
3. **The POS menu loads in two query waves** and is refetched whenever the POS opens.
4. **Printing marks a job as printed before the printer succeeds**, and the claim endpoint scans every active order rather than only pending jobs.

The web admin already has a good optimistic status hook (`useOrderStatusTransition`) but needs the same read model, polling fallback and print-job visibility.

## 2. Goals

- A merchant order detail opens from cached data in under 200 ms and refreshes in the background.
- A status tap gives immediate feedback, cannot double-submit, and recovers from a timeout.
- A GrabFood order creates durable print jobs in the same transaction as the order.
- A print job is only marked printed after the printer acknowledges success; failures retry with backoff and become visible.
- The POS menu loads in one query wave and is cached between opens.
- The web admin exposes the same order state and print status as the merchant app.
- Realtime remains the fast path, with a visible-tab polling fallback.

## 3. Non-goals

- Replacing Supabase or moving the database region.
- A full offline-first POS that can create orders without connectivity.
- Rewriting the order state machine or payment flows.
- Multi-restaurant or multi-tenant support.
- A new message broker or Kafka-style event bus.

## 4. Current evidence

| Area | Current behaviour | Location |
|---|---|---|
| Order detail | Order, items, modifiers, events, shipment and payment are fetched sequentially. | `apps/merchant/lib/features/orders/data/merchant_order_repository.dart:140` |
| Detail refresh | Realtime invalidation plus a five-second poll. | `apps/merchant/lib/features/orders/presentation/screens/admin_order_detail_screen.dart:166` and `:177` |
| Status button | No in-flight guard, spinner or optimistic status on the detail screen. | `apps/merchant/lib/features/orders/presentation/widgets/advance_status_button.dart:125` |
| Status client | Refreshes the Supabase session before every request and has no timeout. | `apps/merchant/lib/features/orders/data/merchant_api_client.dart:25` and `:82` |
| Grab ready | The status route waits on Grab before completing the local transition. | `apps/web/src/app/api/admin/orders/[id]/status/route.ts:210` |
| POS menu | Five queries in two waves; auto-disposed and refetched on open. | `apps/merchant/lib/features/pos/data/pos_repository.dart:65` |
| Print claim | Scans every active order in the window, then queries per order. | `apps/web/src/lib/printing/claim.ts:54` |
| Print durability | The `printed_*` marker is inserted at claim time, before the printer succeeds. | `apps/web/src/lib/printing/claim.ts:104` |
| Merchant auto-print | Claims on realtime event or screen mount; stops on first printer failure. | `apps/merchant/lib/features/printing/data/auto_print_service.dart:47` |
| Order list | Realtime only; no polling fallback on the orders screen. | `apps/merchant/lib/features/orders/presentation/screens/admin_orders_screen.dart:46` |
| Web admin status | Optimistic status with rollback already exists. | `apps/web/src/app/admin/orders/hooks/useOrderStatusTransition.ts:58` |

## 5. Target architecture

### 5.1 Durable print queue

Add a `print_jobs` table:

```sql
create table print_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  job_type text not null check (job_type in ('kitchen_docket','receipt','grabfood_ticket')),
  status text not null default 'pending'
    check (status in ('pending','printing','printed','failed')),
  attempts int not null default 0,
  available_at timestamptz not null default now(),
  locked_until timestamptz,
  printed_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, job_type)
);

create index print_jobs_claim_idx
  on print_jobs (status, available_at, created_at)
  where status = 'pending';
```

Lifecycle:

1. Order creation/update enqueues jobs with `on conflict (order_id, job_type) do nothing`.
2. A worker claims a batch by leasing rows (`status='printing'`, `locked_until=now()+60s`).
3. The app or bridge prints the bytes.
4. It calls `POST /api/print/jobs/:id/ack` with `success` or `failure`.
5. Success sets `printed`; failure sets `pending` with backoff, or `failed` after the attempt limit.
6. Expired leases are reclaimed by a sweep.

The existing `printed_*` markers become legacy only. Do not dual-mark during normal operation or a failed print will still look complete.

### 5.2 Shared order detail read model

Create one Postgres RPC, `get_order_detail(p_order_id uuid)`, returning:

- order row
- items with modifiers
- events
- latest shipment
- latest successful payment and diner-claim flag

Both the merchant repository and the web admin detail page consume it. The response shape is versioned and tested once, rather than maintained twice.

The client keeps the last successful detail in memory or local storage. On open, render the cached snapshot immediately, then refresh. Realtime events patch the cached order and schedule one reconciliation; the poll is a 20–30 second visible-tab fallback.

### 5.3 Status mutation contract

- Client sends `POST /api/admin/orders/:id/status` with `{ status, request_id }`.
- Server enforces the transition map and compare-and-set as it does today.
- Server returns the canonical order status and updated_at.
- Merchant client:
  - applies the target status optimistically
  - disables the button and shows a spinner
  - uses a 10-second timeout
  - rolls back and shows a retry on failure
  - refreshes the session only on a 401, not before every request
- Web admin reuses `useOrderStatusTransition`; no duplicate state machine.

### 5.4 Provider acknowledgement is separate

For GrabFood `ready`:

- Local status becomes `ready` immediately.
- A separate `grabfood_ready_state` (`pending`, `sent`, `failed`) is shown as a badge.
- A worker retries the Grab call with backoff.
- The kitchen is not blocked by Grab’s API.

If product policy requires Grab acknowledgement before handover, keep the local state `ready` but block the handover CTA, not the kitchen transition.

### 5.5 POS menu read model

Replace the five-query, two-wave fetch with one nested select or one RPC returning:

- categories
- items
- modifier groups
- modifiers
- item-to-group junctions

Cache the result for the POS session and invalidate on a menu-change event. Preload it at app start or when the POS tab is first opened, not on every open.

### 5.6 Incoming order feed

- Realtime remains primary.
- Add a 20–30 second visible-tab poll to the orders list and kitchen board.
- Poll immediately on app resume and on realtime reconnect.
- Surface a “Live / Reconnecting” indicator; do not silently show a stale list.
- After a reconnect, do one full refresh before resuming incremental updates.

## 6. Workstreams

### Workstream A — Print queue and bridge (P0)

- Migration: `print_jobs`, indexes, RLS/service-role access.
- SQL function or trigger to enqueue jobs from every order creation path: web checkout, POS counter, table QR, GrabFood, bulk.
- Claim RPC using `FOR UPDATE SKIP LOCKED`.
- Ack/fail RPC with attempt count and backoff.
- Lease-expiry sweeper.
- Update `/api/print/jobs/claim` to return only leased jobs.
- Add `/api/print/jobs/:id/ack`.
- Update merchant `AutoPrintService` to ack after printer success and release on failure.
- Update print bridge to ack success/failure and keep its local retry queue only as a transport buffer.
- Add admin print status and retry action.

**Acceptance:** a Grab order creates two pending jobs in the same transaction; a printer failure leaves the job retryable; a successful print is marked printed exactly once; concurrent app and bridge claims never double-print.

### Workstream B — Order detail read model (P1)

- `get_order_detail` RPC and generated types.
- Merchant repository uses the RPC.
- Web admin detail page uses the RPC.
- Client-side cached snapshot with background refresh.
- Replace the five-second poll with 20–30 seconds, visible-only.
- Add tests for cache hit, cache miss, stale snapshot, RPC error and realtime patch.

**Acceptance:** opening a previously loaded order paints content before the network returns; the detail screen issues one read per refresh, not six; the poll stops on terminal status.

### Workstream C — Status mutations (P1)

- Add `request_id` to the status route and audit row.
- Merchant `MerchantApiClient`: 10-second timeout; refresh only on 401.
- Merchant `AdvanceStatusButton`: optimistic status, spinner, disable, rollback, retry.
- Detail and list share one mutation controller.
- Web admin: reuse existing optimistic hook; add timeout and request id.
- Split Grab ready into local transition + provider acknowledgement state.

**Acceptance:** double-tapping sends one request; a dropped connection shows a retry instead of hanging; a failed transition restores the previous status; a Grab outage does not block the kitchen.

### Workstream D — POS menu and order feed (P2)

- One-query/RPC POS menu read.
- Session cache + invalidation on menu changes.
- Preload at app start or first POS open.
- Orders list and kitchen board polling fallback.
- Realtime connection indicator and reconnect refresh.

**Acceptance:** POS menu opens from cache; a cold load takes one query wave; a missed realtime event is recovered within 30 seconds; the UI never silently shows stale data.

### Workstream E — Web admin parity and rollout (P2)

- Use the shared order detail RPC.
- Show print job state (`pending`, `printing`, `printed`, `failed`) and a Retry action.
- Add realtime connection status and polling fallback to the admin orders list.
- Add feature flag `PRINT_JOBS_V2`.
- Add metrics: claim latency, print success rate, retry count, failed jobs, order detail p95, status mutation p95.
- Rollout: migrate, deploy API + worker, upgrade bridge and app, enable flag, verify, then remove legacy markers.

**Acceptance:** web and merchant show the same order state and print state; a failed job is visible and retryable from web admin; rollout can be reverted by disabling the flag.

## 7. Delivery sequence

1. **Plan + baseline (this branch).** Merge the plan, capture current p50/p95 timings and query counts.
2. **Print queue migration + API (PR 1).** Additive migration, claim/ack, worker, tests; no UI change yet.
3. **Bridge + merchant ack (PR 2).** Upgrade clients; verify exactly-once and failure retry.
4. **Order detail RPC + merchant cache (PR 3).**
5. **Status mutation hardening (PR 4).**
6. **POS menu + feed fallback (PR 5).**
7. **Web admin parity + rollout (PR 6).**

Each PR should be independently deployable. The print queue is the only change that needs a coordinated client rollout; feature-flag it.

## 8. Test plan

### Database

- Job matrix for web, POS, table QR, GrabFood, bulk, pending vs paid.
- Concurrent claims return each job once.
- Lease expiry reclaims a crashed worker.
- Ack is idempotent.
- Failure backoff and max-attempt transition to `failed`.

### Merchant app

- Cached detail renders before network; refresh updates in place.
- Status tap is optimistic; timeout rolls back; retry succeeds.
- Double tap produces one request.
- Realtime disconnect triggers poll; reconnect triggers refresh.
- POS menu cold/warm load; menu change invalidates cache.
- Printer offline: job remains retryable and is visible as failed after max attempts.

### Web admin

- Order detail uses the shared RPC and shows print job state.
- Status transition optimistic/rollback matches merchant.
- Print retry works from the order detail.
- Realtime disconnect indicator and polling fallback.

### End-to-end

- Grab sandbox submit-order -> order appears -> two print jobs -> bridge prints -> ack -> printed.
- Printer powered off during a Grab order -> job retries -> power on -> prints once.
- App and bridge both running -> no duplicate print.
- Network loss during status update -> no duplicate transition; UI recovers.

## 9. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Double printing during rollout | New queue is authoritative; disable legacy claim path when flag is on; unique `(order_id, job_type)`. |
| Print jobs lost on deploy | Additive migration first; worker drains before flag flip; failed jobs visible. |
| Order detail RPC shape drifts | One shared contract + generated types + contract tests. |
| Status optimistic state masks a real server change | Server revision/updated_at wins; clear optimistic value when server status changes. |
| Polling load | Visible-tab only, 20–30 s, coalesced; realtime remains primary. |
| Grab API outage blocks kitchen | Separate provider acknowledgement state and background retry. |

## 10. Open decisions

- Enqueue jobs via a DB trigger or explicit calls from each order-creation RPC. Recommendation: a single `enqueue_print_jobs(order_id)` function called by every creation path, plus a trigger for status transitions that add a receipt.
- Whether a Grab `ready` order may be handed over before Grab acknowledges. Recommendation: allow kitchen `ready`, show provider badge, block handover only if policy requires it.
- How long to retain `print_jobs`. Recommendation: 30 days, with failed jobs retained until acknowledged.
- Whether the merchant app or the LAN bridge is the primary printer. Recommendation: both may claim; the queue guarantees exactly one. Prefer the bridge for always-on printing and the app for manual reprints.

## 11. Branch and card

- Branch: `fix/merchant-order-reliability`
- Base: `origin/master` @ `9140730`
- Trello: Bakaris Enterprise -> Madkrapow doing
- This document is the planning artifact; implementation PRs should link back here.
