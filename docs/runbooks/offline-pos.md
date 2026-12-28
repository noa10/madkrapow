# Counter POS outage runbook

**Release gate:** rehearse the two clients and the actual printer on an isolated store before depending on this flow. Approval to deploy is separate. A local cash sale is not a web customer preorder. There is no offline bank verification, courier booking, customer checkout or remote kitchen service.

## Before a shift

1. Use a dedicated, access-controlled device, automatic date/time, a regular browser profile or the installed merchant app, and enough free disk space. Don't clear site/app data, reinstall, change the store URL or wipe a profile with work outstanding. An unsynced sale exists on **that station**, not in a cloud backup. Protect the register and secure the device when left unattended.
2. Sign in online as the assigned cashier. Open POS once, refresh the menu, choices, prices and tables, and compare a sample dish and paid extra to the approved menu. Confirm offline readiness. An offline restart needs a previously verified and locally restorable session for that same cashier. **Merchant:** while online, set a 4–6 digit offline PIN from the POS toolbar (**Set offline PIN**). The PIN is stored for that cashier on that device only. It unlocks the register and renews the 12-hour offline lease after expiry or an offline cold restart; five wrong attempts lock the PIN for one minute. Without a PIN, the app allows offline POS only while the previously verified 12-hour lease is still valid. A stored session is never treated as online verification: only a successful online check or the local PIN unlocks offline operation, and if online verification rejects the session, reconnect and sign back in as the original cashier. A cached menu alone does not authorize sales. Syncing and automatic printing of already-recorded sales continue while the POS is locked; new sales, tender confirmation and reprint actions require unlock.
3. **Browser:** use an HTTPS production build or localhost for a rehearsal. Follow the [web setup](../pos-web-offline.md). Open **Reconciliation & print queue → Local print bridge settings**. Configure the register with the loopback bridge (default `http://127.0.0.1:7420`) and a station-specific random `OFFLINE_PRINT_TOKEN` of at least 16 characters. Configure that token and an absolute, durable, private `OFFLINE_PRINT_SPOOL_DIR` on its [bridge](../../scripts/print-bridge/README.md). One running bridge owns the spool. Keep this token distinct from the legacy token and server secret. Never embed it in a public bundle. A LAN bridge needs a trusted, isolated LAN, allowed origin and browser permission. Test before service. Without a paired bridge, cash printing is manual using the local ticket buttons, **not** a second automatic cloud print.
4. **Merchant:** configure the receipt printer's actual LAN address and port in the app, enable direct printing, and use its test function on the rehearsal printer. The phone sends local ESC/POS directly, not through the web bridge. Without a configured printer at sale creation, the sale relies on server printing after sync instead. A later settings change doesn't transfer ownership.
5. Test one receipt and one kitchen docket on each register. Check the printer has power, paper and reachable LAN. Keep a numbered paper log available for device, power, LAN or storage failure. Do not use real customer data or money for rehearsal.

## Adding special instructions to a new order

In the **Merchant POS** or **web POS**, open the current sale (on a phone, **Review sale**). Enter up to 500 characters in **Special instructions for this order** below the cutlery choice, before **Charge**. This applies to the entire dine-in or take-away order. Keep dish-specific notes on the dish itself. The instructions appear on **both the customer receipt and kitchen docket**; do not enter private staff notes.

The saved draft, local prints and later upload use the same text, even after a restart. A completed or cleared sale starts with an empty field. Existing tickets are not edited during settlement. For web registers, update the local bridge before enabling this client: an older bridge will ignore whole-order instructions. Test both slips with a synthetic instruction such as “Pack sauces separately”.

## During an outage

- Keep the local network powered. Losing outside internet is different from losing all Wi-Fi. Record **new cash** pickup/take-away sales; new cash dine-in also requires a known cached table. Check table occupancy in person. Do not settle existing tickets, accept QR/transfers or change tables while offline.
- Wait until the payment prompt opens: the register must first persist its unique transaction ID and draft. If the device cannot save, **do not collect** using that register. Use the agreed manual fallback. Explicitly confirm receipt of cash once. Record the local reference on any paper backup.
- A pending sale is saved locally. Never create a second sale because the order isn't in remote reports. A crash between physical collection and confirmation is inherently ambiguous: locate the unconfirmed draft, compare cash/ticket/time with the cashier, and confirm only if paid. Reject an unpaid draft only when certain the customer has not paid.
- If a receipt/docket is missing, inspect the printer, its buffer and the kitchen first. **Sent is not proof of paper.** A lost acknowledgment can mean printing already occurred. For local jobs use the original register's review controls. Confirm the original if found; otherwise deliberately request a marked copy only after checking. If still unsure, leave the job in review. For server jobs, the admin **Print jobs** panel offers **Confirm paper printed** or **Reprint after checking**. An expired unacknowledged lease is parked, not automatically reclaimed.

## After the connection returns

1. Bring the signed-in app or POS tab to the foreground. Leave it open until the pending count drains. Workers retry on reconnect, app startup and periodic checks while running. A killed app, sleeping phone or closed tab cannot run retries. Web: **Reconciliation & print queue**. Merchant: **Pending sales and printing**. The register verifies the staff session online and unlocks when verification succeeds; if it remains locked, enter the offline PIN, or reconnect and sign back in as the original cashier if prompted. Pending-sale sync and automatic printing continue even while the POS is locked; new sales, tender confirmation and reprint actions wait for unlock.
2. For **Needs reconciliation**, retain the original transaction UUID, amount, tender time, items and device. Ask the manager to compare the till record with the order/payment ledger before retrying the same sale. A changed price, unavailable item, inactive table, another cashier, clock error or conflicting payload must never cause a new UUID or a silent price change. Escalate an unresolved conflict rather than editing a confirmed payment or deleting the queue. No automatic override of server pricing is provided.
3. Reconcile local references to server order numbers, cash drawer and payment-method totals. Reports use the original settled payment instant in `Asia/Kuala_Lumpur`, not the upload date. Review unknown methods and estimated legacy dates separately. Recheck printed jobs independently: **a sale can be synced while its print still needs review**.

## Rollout and rollback

- Use a new test database with synthetic data only. Before an approved rollout, capture a restorable database backup including order/payment/audit tables, print jobs/events and the transaction ledger, all local spools, and the release versions. Rehearse restore separately. Pause new transactions and drain older app/bridge queues. Review every uncertain job before changing print ownership.
- Apply these migrations in order after the repository's prior migrations:
  1. `20261213181000_pos_idempotency.sql`
  2. `20261213182000_pos_payment_date_reports.sql`
  3. `20261213183000_guard_uncertain_print_jobs.sql`
  4. `20261214100000_pos_restore_permissions.sql` (repeatable, permissions only).
- Before opening the API, run the [permission check](../../scripts/backups/verify_pos_permissions.sql) using `psql -X -v ON_ERROR_STOP=1` on the explicit target and verify staff reports. After a restore without privileges follow the [isolated repair and verification procedure](../self-hosted-supabase.md#disaster-restore-host-lost); the old two permission scripts alone are insufficient. Stop on any failure.
- Roll out the **API first**, then bridge, browser and merchant. Do not enable offline clients against an older API: a legacy endpoint can ignore the UUID and duplicate a sale. Reload old tabs and confirm all active registers use the keyed path. The unkeyed compatibility path for legacy clients does not protect against a lost response.
- A keyed request freezes `idempotency_key`, `recorded_by_staff_id`, `expected_total_cents`, UTC `sold_at`, `print_locally` and order fields. Only an identical replay by the same cashier returns the existing result. Reusing an ID with changed details is a conflict. A new sale more than 5 minutes ahead of the server or over 31 days old is held for review. QR must be checked online and sent promptly; no local-print or backdated QR beyond 5 minutes. A previously committed replay is checked before current menu or clock rules.
- For rollback, stop new captures and workers first. Preserve unsynced devices and private print spools. Reconcile in-flight jobs and retain the keyed API, ledger and print guards until every recorded UUID is accounted for. Prefer an application-only rollback with the compatible new server; never replay the queue into an old endpoint. A database restore can lose recent commitments. Recover on an isolated host and reconcile all later transactions before cutover. Do not erase the ledger, operator decisions or device records to clear a warning.

## Repeatable checks without a live store

From the repository root with dependencies and a cached Playwright Chromium available (the merchant probe also needs Flutter dependencies and the generated test config):

```sh
# Real register UI, mock identity/catalogue/server, isolated Chromium profile.
npx --no-install playwright test -c e2e/pos-offline.config.ts

# Each client, separate restarts, TCP printer simulator, real API handler,
# real SQL functions/report view on synthetic PGlite data; auth transport stubbed.
RUN_POS_JOURNEY=1 RUN_MERCHANT_JOURNEY=1 npm test -- scripts/pos-offline-journey.test.mjs

# Real concurrent PostgreSQL sessions using only a fresh, network-disabled
# disposable container and an already cached postgres:17-alpine image.
bash scripts/verify-pos-offline-concurrency.sh

# Synthetic logical backup and permission recovery, including same-key replay.
bash scripts/verify-pos-offline-restore.sh
npm test -- scripts/pos-restore-permissions.test.mjs

npm test -- apps/web/src/app/api/pos/orders apps/web/src/lib/pos/offline \
  apps/web/src/app/api/admin/sales-reports apps/web/src/lib/reports \
  apps/web/src/lib/printing scripts/print-bridge scripts/print-jobs.test.mjs
(cd apps/merchant && flutter test --no-pub test/features/pos test/features/printing test/features/analytics)
```

## Physical acceptance checklist (not established by automated tests)

For **each** browser station and Android hardware build, record device/build, network conditions, cashier, test date, local UUID, server number, receipt/docket counts, and reconciliation outcome. Use an isolated test outlet, synthetic cashier and dedicated printer, not production.

- [ ] Confirm normal online sales, cashier isolation, menus with a required choice and priced extra, current tables, and correct paper layout.
- [ ] Disable WAN/mobile data while retaining printer Wi-Fi (airplane mode, then Wi-Fi on a LAN without internet). Confirm a cash pickup and a new cash dine-in, each with one receipt and one docket. No online payment is attempted.
- [ ] Interrupt a prepared but unpaid draft. Restart and check it cannot silently collect or sync. Repeat after cash confirmation, then force-close and reopen without internet. Confirm the original saved reference is present and no duplicate paper appears.
- [ ] Disconnect the printer before sending. Then interrupt a second print after sending but before acknowledgment. Restart the bridge/device and inspect the review controls. Resolve one as already printed; explicitly authorize one marked copy only if needed. There must be no unattended second print.
- [ ] Reconnect with the same cashier. Drop the response after a successful test commit and reopen. Confirm exactly one server order, one payment and no duplicate automatic prints. Check a different cashier cannot drain the queue.
- [ ] Test price drift, a sold-out option and an invalid clock. Each remains in review with the amount originally collected; no repricing, deletion or second charge.
- [ ] Check the remote sales page and CSV either side of midnight MYT. Upload the previous day's pickup after midnight; it belongs on the original payment day. Compare cash and verified online QR separately. Verify all station queues, uncertain jobs and drawer totals before sign-off.
