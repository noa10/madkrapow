# Telegram pickup: hosted deployment, proof and rollback

For dish photos, private Commands and the optional isolated rehearsal, see the [staging guide](telegram-staging-gateway.md).

**Release state: off.** Implementation and local tests do not register webhooks, provision a scheduler, deploy a database or approve customer orders. Never turn on a poller and a webhook for the same bot. This integration is pickup-only.

Opening a pull request, deploying an arbitrary branch preview or applying the SQL does **not** enable Telegram. The application requires an explicit opt-in on a named release ref, its matching database binding and verified provider settings. An operator must schedule workers and register the webhook separately. The earlier generic pilot is not an activation path. No other messaging channel is provisioned by this change.

## 1. Pair an isolated environment

Use a dedicated protected Vercel preview on a protected, explicitly approved Git ref with a stable HTTPS hostname, an independent Supabase project, a dedicated test bot and an isolated Stripe sandbox. No production records, inherited kitchen group, bridge, customer email/push targets, delivery integrations, marketplace sync, exports or live keys. Seed synthetic products, two required choices including one charged option, and one store row. Confirm the actual restaurant's Kuala Lumpur service windows, including breaks and overrides, pickup policy, preparation lead time and collection instructions. Do not invent a pickup minimum based on the delivery minimum. Do not enable shared or public staging access.

After acceptance and separate owner approval, repeat the process with **different** bot, site, project, account and secrets for production. First run with staff only. Match environment identities in the provider dashboards; explicit pins cannot tell whether an operator pasted the wrong project into both fields. A production candidate must use the restaurant's exact canonical HTTPS origin (madkrapow.com or www.madkrapow.com); use the non-redirecting variant. Scope secrets to this deployment only. Do not expose tokens, webhook request bodies, checkout URLs, personal details or worker headers in logs, variables with `NEXT_PUBLIC_`, shell history or screenshots.

| Setting | Value and purpose |
|---|---|
| `TELEGRAM_PICKUP_ENABLE_HOSTED` | Absent by default. Set `true` only in the approved deployment environment; never share this opt-in across branch previews. A Next.js production build cannot activate the integration. |
| `TELEGRAM_PICKUP_VERCEL_GIT_REF` | Exact approved protected Git branch name. It must equal the system-provided `VERCEL_GIT_COMMIT_REF`; a missing ref or any other branch fails closed. Enable Vercel system variables. |
| `TELEGRAM_PICKUP_MODE` / `VERCEL_ENV` | `staging` / `preview` or `production` / `production`. Never relabel a deployment. |
| `TELEGRAM_PICKUP_APP_ORIGIN` / `TELEGRAM_PICKUP_DB_ORIGIN` | Exact HTTPS origins without paths or trailing slashes, matching `NEXT_PUBLIC_URL` and `NEXT_PUBLIC_SUPABASE_URL`. Use that project's anon and server-only service keys. |
| `TELEGRAM_PICKUP_BOT_ID` / `TELEGRAM_PICKUP_BOT_USERNAME` | Independently checked numeric ID and username (without @), with matching raw `TELEGRAM_BOT_TOKEN`. The name is checked by the operator tool. |
| `TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_PICKUP_WORKER_SECRET` | Separate random secrets per deployment and purpose. 32–256 URL-safe letters, digits, underscores or hyphens. |
| `TELEGRAM_PICKUP_ACCESS` / `TELEGRAM_ALLOWED_USER_IDS` | `invite` and comma-separated **numeric** tester IDs, not handles or group IDs. Only private chats. `public` is a separate explicit production-only decision. |
| `TELEGRAM_PICKUP_PAUSED` | Start `true`. Only literal `false` permits new orders when the store settings and opening hours also allow them. |
| `TELEGRAM_PICKUP_INSTRUCTIONS` | Verified short collection instructions, one line up to 300 characters. Set a realistic `kitchen_lead_minutes` in store settings and verify it before opening. |
| `TELEGRAM_PICKUP_KITCHEN_CHAT_ID` | Optional. If not used, clear the dedicated station's `telegram_kitchen_group_chat_id` too. Otherwise require the exact same approved negative group ID in both. Do not reuse a production group in staging. This alert is **not** a kitchen ticket. |
| `STRIPE_ENABLED` / `TELEGRAM_PICKUP_STRIPE_ACCOUNT_ID` | `true` and the exact approved `acct_…`. Use matching `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` and endpoint-specific `STRIPE_WEBHOOK_SECRET`. Test keys only in preview; live keys only in production. Direct account only, not Stripe Connect. |

See [example settings](../../apps/web/.env.example). In a secure operator environment with the chosen variables (including the actual Vercel environment and ref values verified from the target), run `node scripts/setup-telegram-pickup.ts --check` (Node 24+). It checks only the local configuration and prints a non-secret SHA-256 binding of mode, site, DB, bot ID and Stripe account. It does **not** prove account access or write anything.

## 2. Database before code

These migrations target an installation on the pre-pickup master schema. An earlier **private rehearsal** may have used the same migration timestamps with different SQL and a different event function signature. Do not point this code at that database or mark those versions as re-applied. For rehearsal, start with a fresh isolated database and replay the exact reviewed migrations. For retained data, stop and prepare a separately reviewed forward migration and restore test first.

1. Back up with roles, policies, grants and functions intact; rehearse a restore in isolation. Do not use a privileges-stripped restore or assume a POS-only repair script covers bots. Revoke access to restored workers/keys and keep print and messaging disconnected. Never point a restored staging copy at live endpoints.
2. Apply the repository migrations in order. In particular: [session and cart](../../supabase/migrations/20261214183000_bot_pickup_pilot.sql), [short code](../../supabase/migrations/20261215001000_bot_checkout_display_code.sql), [hosted operations](../../supabase/migrations/20261215012000_telegram_pickup_operations.sql), then [processor issue recovery](../../supabase/migrations/20261215132000_telegram_pickup_processor_issue_clear.sql). None creates an installation. Ensure the migration log and PostgREST schema cache are current before enabling the updated worker. The additive repair is not required for existing storefront or POS use with Telegram pickup disabled.
3. Check the actual roles, RLS and permissions. The following read-only smoke query expects all columns false for anon and authenticated, only `installation_read`, `worker_claim` and `clear_transient` true for service_role. Check the full set of functions and grants in the migrations, including the existing event/session RPCs and lack of direct ledger and outbox privileges. The service role must have the intended RLS behavior.

```sql
select r,
  has_table_privilege(r,'public.telegram_pickup_installation','select') installation_read,
  has_table_privilege(r,'public.telegram_pickup_orders','select') direct_ledger,
  has_table_privilege(r,'public.telegram_pickup_outbox','select') direct_outbox,
  has_function_privilege(r,'public.claim_telegram_pickup_notifications(text,integer)','execute') worker_claim,
  has_function_privilege(r,'public.clear_telegram_pickup_processor_issue(uuid,text)','execute') clear_transient,
  has_function_privilege(r,'public.queue_telegram_pickup_status()','execute') trigger_direct
from unnest(array['anon','authenticated','service_role']) roles(r);
```

4. Only after verifying all identifiers and permissions, have the **database owner** install exactly one row. Replace the placeholder with the digest from the local check. A conflicting row must fail: reconcile it instead of overwriting it. Production requires separate approval and a fresh production digest. Existing orders are tied to their installation.

```sql
insert into public.telegram_pickup_installation(slot,mode,binding)
values (1,'staging','<64-character binding from this staging deployment>');
```

## 3. Deploy paused, verify, then enable staff

- Deploy the matching server with `telegram_bot_enabled=false` in the active store, `TELEGRAM_PICKUP_ACCESS=invite` and `TELEGRAM_PICKUP_PAUSED=true`. Check that other payment and store channels retain their intended settings. Use a stable HTTPS endpoint, no redirects, no caching and narrow callback exceptions to preview protection. Do not remove deployment protection globally. Keep workers private and allow the approved browser to view `/bot-payment/success` and `/bot-payment/back`.
- Configure **one** matching Stripe endpoint at `/api/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`. If using the storefront's endpoint, extend its subscriptions; don't create a duplicate subscriber or replace the existing signing secret. Validate a test event and its signing secret in staging. Only a verified paid session or authenticated Stripe reconciliation can advance the order. The return page never confirms payment.
- Configure and verify the worker schedule below. Stop the dedicated test bot's local poller. With approval, run `node scripts/setup-telegram-pickup.ts --register=staging`. It checks the bot ID and username, actual Stripe account, authenticated deployment health, exact binding, paused invite-only settings and existing webhook. It refuses to replace another destination. It registers `/api/bots/telegram/webhook` with a secret token for `message` and `callback_query` only, retaining pending updates. Never bypass a conflict; check the currently registered owner. Run `node scripts/setup-telegram-pickup.ts --verify=staging` to read back the destination. If registration was interrupted, verify before retrying. Telegram does not return the secret; test a real allowed private `/start` to verify it.
- Keep the app paused until registration, health and backups are verified. Enable pickup and Telegram on the correct store row and deploy `TELEGRAM_PICKUP_PAUSED=false` for **invite-only** testing. The protected health response distinguishes configured intake from `open` right now. An unlisted user must not receive order data. Do not open to customers until the acceptance list below passes. Production uses the same explicit commands with `=production` only after separate authorization.

## 4. Workers and monitoring are required

On a trusted scheduler, run `node scripts/run-telegram-pickup-workers.mjs --run=staging` every minute. Supply **only** `TELEGRAM_PICKUP_MODE`, `TELEGRAM_PICKUP_APP_ORIGIN`, `NEXT_PUBLIC_URL` and `TELEGRAM_PICKUP_WORKER_SECRET` for that deployment. No Stripe, Telegram or DB keys on the scheduler. Use `--run=production` only for a separately approved production installation. Keep the scheduler running when intake is paused. This patch does not provision a scheduler, configure paging or send external alerts.

The runner sends bearer-authenticated POSTs to `/api/cron/telegram-pickup/reconcile` and `/notify` under the same prefix, then checks `/health`. Page an operator for a failed tick, a missing heartbeat, alerts in a 200 response, or any 503. Do not export private response bodies to a public monitor. Verify the failure alert and heartbeat monitor before opening.

- Reconciliation checks up to eight pending orders per call (four concurrent). Linked sessions qualify after two minutes. An unlinked reservation can be released after 31 minutes because payment links are never sent before persistence. A signed failure/expiry restores the unpaid cart. A paid, mismatched, conflicting or ambiguous result must never be blindly retried as a new sale, charged twice or refunded automatically. Investigate missing or delayed webhooks using the dashboard and the matching session, amount in MYR, payment intent, order, ledger and print state. Pending after 70 minutes is unhealthy; prolonged ambiguity requires manual review.
- State transitions queue notices transactionally. Each notification batch claims four jobs for two minutes. Transient failures back off from 15 seconds, respect provider rate limits and stop after six attempts. Older unsent statuses are superseded. A lost send acknowledgement can duplicate a Telegram message, **not** the sale; a queued print is not proof of paper. An unresolved target or group must not be silently redirected. The kitchen must rely on the merchant order, not a chat alert.
- For `failed_notices`, `overdue_notices` or `payment_issues` inspect the affected IDs, current stage, attempts and outcome privately as DB owner. Verify recipient, current state and whether a message actually arrived before any manual action. If permitted, requeue only the exact verified failed row with a guarded ID/state/attempt predicate; never edit sent rows, skip the identity check, bulk-reset or replay payments. A corrected identity mismatch needs an operator to review and clear the issue. Document the decision. If worker demand exceeds its batch limit, shorten the tick interval after measuring load.

## 5. Evidence required before launch

- [ ] Fresh staging restore, RLS/ACL checks, stable webhook reachability, no redirects. Confirm a wrong pairing or missing worker credential fails closed. Verify monitoring on a simulated missed tick.
- [ ] From the approved test bot, browse multiple pages, complete required modifiers, review the correct pickup instructions, amount, preparation estimate and short `MK-…` code. Test closed hours, the midday break, stale options, sold-out items and pause. A basic controlled example is RM12 + RM2 egg, one free choice, RM14 total, no address or delivery.
- [ ] In the actual Stripe sandbox, verify success, declined payment and safe retry, browser Back, delayed success/failure, expiry, lost callback and duplicate delivery. One successful purchase must yield one payment and one pickup, correct sales/CSV and zero delivery bookings. No payment for abandoned orders. A pause must stop new checkout but preserve `/status`, existing `/pay`, unpaid `/cancel` and settlement.
- [ ] Using that **same** order, verify the Android merchant screen, exact code, both options and the actual designated staging printer: one receipt and one kitchen docket, no extra copy after webhook replay. Verify Ready → Collected and the matching private chat. Check the kitchen alert only in an explicitly approved test group.
- [ ] Rehearse notification throttling, operator recovery, late Stripe confirmation and the pause procedure. Compare the payment ledger and report day around midnight MYT. Check the ordinary website checkout, POS and admin flows for regressions. Sign off first on invite-only, then separately on any public launch.

**Rollback:** immediately disable `telegram_bot_enabled` on the active store, then set the app pause flag. Keep the same allowed users, environment identity, workers, Stripe settlement webhook and status support active. Drain pending orders, review uncertain outcomes and verify every paid order against its ledger and print queue. Do not remove the installation, reset orders, drop tables or restore an old snapshot over settled sales. If a code rollback is required, use a version that still handles the outstanding hosted sessions. Never switch a paid customer to another endpoint or environment while settlement is outstanding.

## Local reproduction

With Node 24+ and locked dependencies installed, run from the project root in a clean synthetic environment:

```sh
npm run typecheck
npm run lint:parity
node --test scripts/telegram-commands.node-check.mjs scripts/telegram-photo-inventory.node-check.mjs scripts/telegram-staging-gateway.node-test.mjs
npm test -- --maxWorkers=2 scripts/bot-pickup-{full-schema,postgres,journey}.test.mjs \
  scripts/telegram-deployment.test.mjs scripts/telegram-hosted-pickup.test.mjs \
  apps/web/src/app/api/bots/telegram apps/web/src/app/api/webhooks/stripe \
  apps/web/src/lib/bots/__tests__/reconciliation apps/web/src/lib/bots/__tests__/checkout-telegram \
  apps/web/src/app/bot-payment apps/web/src/app/api/checkout/verify
```

The joined test calls the actual handlers over loopback with all migrations applied in embedded PostgreSQL. It checks real Stripe SDK signatures on synthetic events. Supabase HTTP transport and all provider calls are substituted. It does not prove a deployed ingress, the real hosted DB role setup, external message delivery, merchant hardware or paper.

References: [Telegram setWebhook](https://core.telegram.org/bots/api#setwebhook), [Stripe webhook verification](https://docs.stripe.com/webhooks), [Stripe Checkout fulfilment](https://docs.stripe.com/payments/checkout/fulfill-orders), [idempotency](https://docs.stripe.com/api/idempotent_requests).
