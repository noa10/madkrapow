# Telegram pickup: photo menu, native Commands and private staging

**State: not deployed.** These steps do not authorize a provider change. No script runs at install. Keep all unrelated integrations, live payments, real customer records and normal POS devices out of this rehearsal. A local rehearsal is not a hosted installation. Use only the approved staging bot and Stripe sandbox. A chat, an image or a printout is not proof of a payment.

## What a customer should see

Open the approved private chat and press **Start**. The native menu offers **Browse pickup food**, **View your cart**, **Track your pickup** and **Get help**. The bot keeps payment and cancellation inside the checkout; it never presents an unconditional “charge” command.

Selecting one dish displays one photo, the base price, description if available and any required options. Choose enough valid options to reveal **Add to cart** (or **Skip & add to cart** on an optional group). The final button includes the chosen extras in the amount. The bot does not post the entire image library into the chat. An unavailable photo or a definite photo rejection falls back to the same text controls. An uncertain acknowledgement triggers recovery to the current selection instead of a blind second upload.

Menu, Cart, Help, Status and Start must not discard an in-progress draft. A different dish asks for confirmation before replacing unfinished work. An unpaid checkout remains read-only with **Resume payment** and **Cancel pending checkout**; confirm a cancellation explicitly. A stale selection cannot add the same line twice. A paused or closed store does not accept new checkout.

## 1. Prepare the active pickup catalogue

- Use an owner-approved menu snapshot in the **isolated** test database. Match the storefront's active, non-archived categories, prices in cents, available items, modifier names, prices, requirements and selection limits. Do not copy production customers or orders. The bot reads menu tables directly, not an independent price list. The sample historical seed is not proof of the current menu.
- For the private rehearsal, create a canonical private directory outside the checkout with exactly one image named `<lowercase-menu-uuid>.jpg` or `.png` per active item. Use real, approved menu photos and no symlinks. Use the canonical path, for example `/private/tmp/...` rather than a symlink such as `/tmp` on macOS. The app sends image bytes directly to Telegram; images are **not** hosted through the gateway. The preflight uses a conservative 5,000,000-byte limit, width + height ≤10,000 and aspect ratio ≤20:1.
- Export only the approved active inventory as a local JSON array. An example row: `{"id":"00000000-0000-4000-8000-000000000001","name":"Fixture rice","price_cents":1200,"is_available":true}`. Run `node scripts/check-telegram-photo-inventory.mjs /absolute/menu.json /absolute/photos`. Require `ok:true` and `ready` equal to the independently verified storefront count. The script checks the supplied inventory, not omitted products, full pixel decoding or the visual match between dish and photo. Review each on a real phone.
- On a separately approved **hosted** environment only, an alternative is `TELEGRAM_CATALOGUE_IMAGE_BASE_URL` pointing to a single approved public HTTPS directory ending in `/`, e.g. an approved public storage prefix `/storage/v1/object/public/images/menu-items/`. URLs must be direct JPEG or PNG assets, without query strings, credentials or private storage links. Incompatible formats and disallowed locations use text instead. Never expose the test database, buckets or assets for this purpose.

## 2. Choose one isolated topology

For permanent hosted staging follow the [hosted runbook](telegram-pickup.md). Leave `TELEGRAM_PICKUP_MAC_STAGING`, `TELEGRAM_PICKUP_LOCAL_ORIGIN` and `TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME` **absent**, never just empty. For the optional private workstation below, use a fresh disposable project and a separate local development build. Do **not** set a fake Vercel environment. The normal hosted and production URL validation has not been relaxed.

| Service | Loopback target | Visibility |
|---|---|---|
| Dedicated local Supabase API / Postgres | `127.0.0.1:55321` / `127.0.0.1:55322` | Private only; no tunnel to either |
| Next.js rehearsal app | `127.0.0.1:55330` | Private, including admin, health, workers and Stripe forwarding |
| Restricted Telegram gateway | `127.0.0.1:55331` | The **only** eligible target for an explicitly approved HTTPS ingress |

Confirm actual Docker port bindings, host firewall and storage isolation before starting. A URL containing localhost is not proof Docker bound a port privately. Never reuse a production configuration, copied secret file, previously paired DB, printer spool or exposed dashboard. Apply migrations in sequence and verify role grants using the [hosted procedure](telegram-pickup.md).

Load only scoped secrets through a private operator session or secret manager. Never paste them into chat, arguments, source, logs, a tunnel URL or this file. The app uses the common test profile and secret fields in the hosted runbook plus these requirements:

- `NODE_ENV=development`; unset `VERCEL`, `VERCEL_ENV` and `VERCEL_URL`. `TELEGRAM_PICKUP_MAC_STAGING=true`, `TELEGRAM_PICKUP_MODE=staging`, `TELEGRAM_PICKUP_LOCAL_ORIGIN=http://127.0.0.1:55330`. Keep the hosted opt-in and hosted branch settings unset. Stop any previous poller for this bot.
- `NEXT_PUBLIC_SUPABASE_URL` and `TELEGRAM_PICKUP_DB_ORIGIN` both `http://127.0.0.1:55321`, with **only the disposable project's** anon and service keys. `NEXT_PUBLIC_URL` and `TELEGRAM_PICKUP_APP_ORIGIN` must both be the exact same approved, non-redirecting, temporary HTTPS callback origin without a trailing slash. Keep the hostname fixed until all sessions settle and the webhook is removed.
- `TELEGRAM_PICKUP_ACCESS=invite`, `TELEGRAM_PICKUP_PAUSED=true`, verified numeric `TELEGRAM_ALLOWED_USER_IDS`, `TELEGRAM_PICKUP_BOT_USERNAME` and the separate `TELEGRAM_PICKUP_PRIVATE_BOT_USERNAME` pin (independently verify the dedicated staging bot; both must match), matching numeric bot ID and raw token, distinct high-entropy webhook and worker secrets, real pickup instructions. Set `TELEGRAM_CATALOGUE_ASSET_DIR` to the approved canonical path. Clear kitchen chat IDs and the public image base. Keep the DB's kitchen group empty.
- `STRIPE_ENABLED=true`. Verify the dedicated sandbox account ID independently and use only matching test keys. Configure the sandbox CLI listener to deliver just `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired` to `http://127.0.0.1:55330/api/webhooks/stripe`. Use that listener's dedicated signing secret. No default project, live events or public Stripe tunnel.
- Explicitly disable `LALAMOVE_ENABLED`, `GRABFOOD_ENABLED`, `HUBBOPOS_ENABLED` and `BILLPLZ_ENABLED` with `false`. Omit their credentials and all credentials for unrelated integrations. Leave real integrations disconnected. Use isolated test-only values for other required development fields.

## 3. Preflight, register and enable only the tester

1. From the repository root with locked dependencies and Node 24+, run `node scripts/setup-telegram-pickup.ts --check` and `node scripts/setup-telegram-commands.ts --check`. Both are **local only**. Compare all pins manually. After approval place the private binding into the isolated DB using the owner-only installation instructions in the hosted runbook. Do not overwrite another installation. This private binding differs from the hosted one.
2. Start the development app on loopback, e.g. `cd apps/web && ../../node_modules/.bin/next dev --webpack --hostname 127.0.0.1 --port 55330`. Run `node scripts/run-telegram-pickup-workers.mjs --run=staging` every minute from the root on the trusted workstation. The private runner only needs `NODE_ENV`, `TELEGRAM_PICKUP_MODE`, the private staging flag, local and public origins, `NEXT_PUBLIC_URL` and the worker secret. Verify healthy local reads, missed-heartbeat and queue alerts. This code does not provision scheduling.
3. Run `node scripts/telegram-staging-gateway.mjs --staging` with only the private staging and mode flags, development environment, public and loopback origins and Telegram webhook secret. Never give the gateway Stripe, DB or worker keys. Permit **only** a separately approved temporary HTTPS ingress to this restricted gateway. Require HTTPS and exact host preservation. It serves only `POST /api/bots/telegram/webhook` with the Telegram secret, and static `GET /bot-payment/success` and `GET /bot-payment/back`. No general app forwarding, query strings or redirects. Verify a return page and that worker and admin paths remain unavailable at the ingress. The callback cannot make the return pages proof of payment.
4. After confirming the staging identities and explicit provider approval, run `node scripts/setup-telegram-pickup.ts --register=staging` and `--verify=staging` using the same script. Health is checked **directly** on loopback, never through the tunnel. Registration is paused and invite-only and refuses a conflicting destination. Private **Start** must work from the approved Telegram account first.
5. Use the staging-only commands utility below with a verified allowlisted private user ID in `TESTER_ID`. It uses Telegram's single-chat command scope. Set `COMMANDS_BACKUP` to a new file path in an owner-only directory outside the repo; the backup is private and must remain available. It stores no token. It will not overwrite custom Commands or a Mini App. If a call times out, verify before attempting another change. Check the actual Telegram phone menu as language-specific defaults or client caching may affect what is visible.

```sh
node scripts/setup-telegram-commands.ts --register=staging --chat="$TESTER_ID" --backup="$COMMANDS_BACKUP"
node scripts/setup-telegram-commands.ts --verify=staging --chat="$TESTER_ID"
```

6. Confirm store pickup and bot settings, operating windows and kitchen lead time. Unpause only once the worker, sandbox listener and test devices are ready. Do **not** change real opening hours to make the rehearsal pass.

## 4. One order across phone, payment, report and paper

Use the isolated hosted environment and a designated staging merchant device and printer for hardware acceptance. Do not install over a production app, reuse a production login, clear register data or expose the local database or merchant routes to the internet.

- [ ] Check the native menu on the actual phone; tap each command without typing. Browse all category pages. Confirm photos, amounts, options, availability and fallback. Keep a partly selected item, then visit Cart and Help, resume, and confirm no loss or duplicate additions.
- [ ] Create one sandbox order with free and charged modifiers. The local test fixture uses RM12 rice + one free choice + RM2 egg, **not a claim about live prices**. Verify the Stripe test status, successful ledger row and sales/CSV amount. Retry the confirmation and verify no second order, payment, receipt or docket job. Confirm zero dispatch.
- [ ] On the Merchant screen check the same `MK-…` code, items and totals. Verify one real receipt and one real kitchen docket at a **designated test station**. Inspect the paper, not just the job queue. If a send was uncertain, check the printer first; never reprint automatically.
- [ ] Advance Ready and Collected using Merchant. The underlying staff API stores collection as `delivered` for this pickup; the bot must say **Collected**. Verify the customer receives the right status. Rehearse pause, closed hours, failed/expired/late Stripe events and a lost notification before sign-off.

## 5. Shut down safely

Pause new orders but leave settlement, status and workers running until all sandbox sessions, notices and print jobs have been settled or reviewed. With permission, restore only the tester's previous menu using `node scripts/setup-telegram-commands.ts --restore=staging --chat="$TESTER_ID" --backup="$COMMANDS_BACKUP"`. Confirm the dedicated webhook identity and pending updates before removing **only that test webhook** without discarding queued updates. Verify the removal before relinquishing the temporary hostname. Stop the approved forwarder, ingress, gateway and test stack. Do not reset another environment.

## Local reproduction (no providers)

```sh
npm run typecheck
npm run lint:parity
node --test scripts/telegram-commands.node-check.mjs scripts/telegram-staging-gateway.node-test.mjs scripts/telegram-photo-inventory.node-check.mjs
npm test -- --maxWorkers=2 apps/web/src/app/api/bots/telegram apps/web/src/lib/bots/__tests__/telegram scripts/telegram-deployment.test.mjs scripts/telegram-hosted-pickup.test.mjs
```

The joined test runs real Next request handlers over loopback with an embedded database and real Stripe SDK verification of synthetic events. It substitutes the provider transports, staff identity and Supabase HTTP transport. The Merchant status endpoint, print loader and ESC/POS byte rendering are exercised, but this cannot verify real chat delivery, a physical device or paper. See [Telegram Commands](https://core.telegram.org/bots/api#setmycommands), [chat menu](https://core.telegram.org/bots/api#setchatmenubutton), [photo input](https://core.telegram.org/bots/api#sending-files) and [Stripe webhook forwarding](https://docs.stripe.com/webhooks).
