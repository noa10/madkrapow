# Web Counter POS offline operation

This is the browser register's setup and recovery procedure; it does not guarantee exactly-once physical printing. Use a production build on HTTPS (or localhost for a test) and a normal browser profile. Do not use a private/incognito window. Browsers can evict unpersisted storage; clearing site data or losing the device can remove unsynced work.

## Prepare the register

1. Sign in as the assigned staff member and open Counter POS online. Wait for the full menu, options and tables. The register stores menu and table data in IndexedDB and warms the POS-only application shell. An offline cold restart requires the same locally restorable staff session, a recent verified staff lease (up to 12 hours) and the cached menu. An expired session that cannot be restored will need a connection and reauthentication. Previously saved sales are not deleted.
2. In **Reconciliation & print queue → Local print bridge settings**, enter the loopback bridge URL (default `http://127.0.0.1:7420`) and the separate, private `OFFLINE_PRINT_TOKEN` from the bridge administrator. This station setting is saved in the browser, not published by a build or sent to the cloud. Do not paste the public/legacy print token. For private-LAN bridges, the browser must be able to reach the approved address; HTTPS browser restrictions can apply.
3. Without automatic local printing, use **Print ticket** for each receipt or kitchen docket. Local-owned cash orders never also request cloud automatic tickets. Deploy/configure the bridge on each affected station before relying on automatic cash printing.

## Take and recover an offline cash sale

1. Prepare the cart and open the payment prompt. The POS must durably save the draft before it asks for payment. If it cannot save, do not collect.
2. Confirm cash received once. **Saved on this device** is not a cloud acknowledgement; the sale remains in pending reconciliation until Mad Krapow confirms the same transaction key.
3. If the register restarts after cash was taken but before the cashier confirmed it, find **Payment not confirmed** in Reconciliation. Verify the payment and original sale time before recording it there. If no cash was taken, explicitly discard the draft. Do not make a new sale or double-collect because the original is not visible in remote reports.
4. QR payments and existing cloud table/bill operations require an internet connection. Offline mode can start new cash sales using the locally stored menu and table list. In case of menu or table conflicts on reconnect, resolve the original transaction through Reconciliation; do not re-enter the sale as a different order.
5. Return online with the same staff account. The register retries pending transactions, including when an earlier response was lost. Use **Retry this exact sale** only after a manager investigates a reviewed sale. The browser keeps completed local entries for up to seven days; unresolved sales/prints stay in the queue.

## Uncertain print

When the bridge or browser cannot determine the outcome, check the printer and physical receipts before confirming a ticket or requesting a reprint. A “sent” bridge result confirms handoff, not that paper was produced. A new reprint requires an explicit action and keeps its own recovery ID so that retrying the same reprint request does not start another copy. If a bridge has been replaced or its spool is inaccessible, use the manual browser fallback only after checking that the first copy is not already present.

## Isolated test

From the repository root run:

```sh
npx --no-install playwright test -c e2e/pos-offline.config.ts
```

This launches the real Counter POS entrypoint in Chromium with a synthetic staff identity, menu, and order API, exercises the actual service worker and IndexedDB using a persistent browser profile, and checks local printable documents. It does not contact production or prove that a physical printer produced paper.
