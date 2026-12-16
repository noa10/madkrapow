import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'
import { APPEARANCE_BOOTSTRAP_SCRIPT, APPEARANCE_STORAGE_KEY } from '../apps/web/src/lib/appearance/theme'

async function startPosFixture() {
  const src = path.resolve('apps/web/src')
  const stub = path.resolve('e2e/fixtures/pos-offline-stubs.tsx')
  const bundles = await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: [
        { find: '@/lib/supabase/client', replacement: stub },
        { find: 'next/link', replacement: '\0pos-offline:link' },
        { find: 'next/image', replacement: '\0pos-offline:image' },
        { find: '@', replacement: src },
        { find: 'react-dom/client', replacement: require.resolve('react-dom/client', { paths: [src] }) },
      ],
    },
    plugins: [{
      name: 'pos-offline-fixture-next',
      resolveId(id) { return id.startsWith('\0pos-offline:') ? id : null },
      load(id) {
        if (id === '\0pos-offline:link') return `export { Link as default } from ${JSON.stringify(stub)}`
        if (id === '\0pos-offline:image') return `export { FixtureImage as default } from ${JSON.stringify(stub)}`
        return null
      },
    }],
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_PRINT_BRIDGE_URL': 'undefined', 'process.env.NEXT_PUBLIC_PRINT_BRIDGE_TOKEN': 'undefined' },
    build: { write: false, lib: { entry: 'e2e/fixtures/pos-offline.tsx', name: 'OfflinePOSFixture', formats: ['iife'] } },
  })
  if (!Array.isArray(bundles)) throw new Error('Expected fixture library bundle')
  const code = bundles[0].output[0].code
  const worker = await readFile('apps/web/public/pos-offline-sw.js', 'utf8')
  const attempts: string[] = []
  let unlistedAssetRequests = 0
  const stored = new Map<string, Record<string, unknown>>()
  const server = createServer(async (req, res) => {
    if (req.url === '/pos') {
      res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
      res.end(
        '<!doctype html><html lang="en" data-theme="light" data-appearance="light"><head><meta charset="utf-8">' +
        '<script>' + APPEARANCE_BOOTSTRAP_SCRIPT +
        'document.documentElement.dataset.fixturePrepaintTheme=document.documentElement.dataset.theme;</script>' +
        '</head><body><div id="root"></div><script src="/_next/static/pos-fixture.js"></script></body></html>',
      )
    } else if (req.url === '/_next/static/pos-fixture.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(code)
    } else if (req.url === '/_next/static/not-in-pos-shell.js') {
      unlistedAssetRequests++
      res.writeHead(200, { 'Content-Type': 'application/javascript' }).end('')
    } else if (req.url === '/pos-offline-sw.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(worker)
    } else if (req.url === '/api/pos/orders' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      attempts.push(raw)
      stored.set(body.idempotency_key, body)
      // Pretend the server committed the first request and the response was lost.
      if (attempts.length === 1) {
        res.destroy()
      } else {
        res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          idempotency_key: body.idempotency_key, display_code: 'OFFLINE-14', total_cents: 1400,
          status: 'paid', payment_method: body.payment_method, order_id: 'fixture-order-14',
        }))
      }
    } else {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/pos`
  return { server, url, attempts, stored, unlistedAssetRequests: () => unlistedAssetRequests }
}

test('Counter POS durably keeps an offline cash pickup and replays one key after restart and lost reply', async ({ playwright }, testInfo) => {
  const { server, url, attempts, stored, unlistedAssetRequests } = await startPosFixture()
  const launch = () => playwright.chromium.launchPersistentContext(testInfo.outputPath('register-profile'), {
    viewport: { width: 1280, height: 900 },
    colorScheme: 'dark',
  })
  let context = await launch()
  let page: Page
  try {
    await context.addInitScript(() => { window.print = () => {} })
    page = context.pages()[0] ?? await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(url)
    await expect(page.getByRole('heading', { name: 'Counter POS' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-fixture-prepaint-theme', 'light')
    await expect(page.getByRole('button', { name: 'Choose options for Fixture Chicken' })).toBeVisible()
    await expect.poll(() => page.evaluate(async (bootstrap) => {
      const shell = await caches.open('mk-pos-shell-1')
      const cached = await shell.match(new URL('/pos', location.href).href)
      return Boolean(cached && navigator.serviceWorker.controller && (await cached.text()).includes(bootstrap))
    }, APPEARANCE_BOOTSTRAP_SCRIPT)).toBe(true)

    expect(await page.evaluate(() => new Promise((resolve, reject) => {
      const channel = new MessageChannel()
      const timer = setTimeout(() => { channel.port1.close(); reject(new Error('POS priming timed out')) }, 4500)
      channel.port1.onmessage = (event) => {
        clearTimeout(timer)
        channel.port1.close()
        resolve(event.data)
      }
      navigator.serviceWorker.controller!.postMessage({
        type: 'POS_PRIME',
        assets: [new URL('/_next/static/not-in-pos-shell.js', location.href).href],
      }, [channel.port2])
    }))).toEqual({ ready: true })
    expect(unlistedAssetRequests()).toBe(0)

    await context.setOffline(true)
    await expect(page.getByText('Offline · new cash sales only')).toBeVisible()
    await page.getByRole('button', { name: 'Take-away', exact: true }).click()
    await page.getByLabel('Customer name').fill('Synthetic Customer')
    await page.getByRole('button', { name: 'Choose options for Fixture Chicken' }).click()
    await expect(page.getByRole('button', { name: 'Choose required options' })).toBeDisabled()
    await page.getByRole('radio', { name: /Extra egg/ }).check()
    await page.getByRole('dialog').getByLabel('Special Instructions', { exact: true }).fill('Less rice')
    await page.getByRole('button', { name: 'Add 1 · RM 14.00', exact: true }).click()
    const instructions = 'Pack separately\nSauce on side <mild>'
    const notes = page.getByLabel('Special instructions for this order', { exact: true })
    await expect(notes).toHaveAttribute('maxlength', '500')
    await notes.fill('  ' + instructions + '  ')
    // This is a live in-memory draft, not a fixture reset. The shortcut must
    // work while offline without changing the draft or prematurely sending it.
    await page.getByRole('button', { name: 'Switch to Dark', exact: true }).press('Space')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), APPEARANCE_STORAGE_KEY)).toBe('dark')
    await expect(notes).toHaveValue('  ' + instructions + '  ')
    await expect(page.getByLabel('Customer name')).toHaveValue('Synthetic Customer')
    await expect(page.getByRole('button', { name: 'Company QR', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: 'Charge RM 14.00', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Collect cash' })).toBeVisible()
    await expect(page.getByRole('dialog')).toContainText(instructions)
    await page.getByRole('button', { name: 'Cash received' }).click()
    await expect(page.getByText('1 pending sale', { exact: true })).toBeVisible()
    await expect(notes).toHaveValue('')
    expect(attempts).toHaveLength(0)

    await context.close()
    context = await launch()
    await context.addInitScript(() => { window.print = () => {} })
    await context.setOffline(true)
    page = context.pages()[0] ?? await context.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    const offlineNavigation = await page.goto(url)
    expect(offlineNavigation?.fromServiceWorker()).toBe(true)
    await expect(page.locator('html')).toHaveAttribute('data-fixture-prepaint-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark')
    await expect(page.getByRole('button', { name: 'Switch to Light', exact: true })).toBeEnabled()
    await expect(page.getByText('1 pending sale', { exact: true })).toBeVisible()
    await page.evaluate(() => localStorage.setItem('test-staff', 'other'))
    await page.reload()
    await expect(page.getByText(/Staff access required/)).toBeVisible()
    await expect(page.getByText('1 pending sale', { exact: true })).toHaveCount(0)
    await page.evaluate(() => localStorage.removeItem('test-staff'))
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Counter POS' })).toBeVisible()
    await expect(page.getByText('1 pending sale', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Choose options for Fixture Chicken' })).toBeVisible()
    await page.getByRole('button', { name: 'Reconciliation & print queue' }).click()
    await expect(page.locator('#pos-reconciliation')).toContainText(instructions)
    // No network or server job is needed to display either local print ticket.
    for (const ticket of ['Cash receipt', 'Kitchen docket']) {
      const opened = page.waitForEvent('popup')
      await page.getByRole('button', { name: 'Print ticket', exact: true }).first().click()
      const popup = await opened
      await expect(popup.locator('pre')).toContainText(ticket)
      await expect(popup.locator('pre')).toContainText('Fixture Chicken')
      await expect(popup.locator('pre')).toContainText('Extra egg')
      await expect(popup.locator('pre')).toContainText('Note: Less rice')
      await expect(popup.locator('pre')).toContainText(instructions)
      await expect(popup.locator('pre mild')).toHaveCount(0)
      await popup.close()
      await expect(page.getByText('Check paper before retrying').first()).toBeVisible()
    }

    await context.setOffline(false)
    await expect.poll(() => attempts.length, { timeout: 30_000 }).toBe(2)
    await expect(page.getByText('0 pending sales', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('OFFLINE-14', { exact: false })).toBeVisible()
    expect(attempts[0]).toBe(attempts[1])
    expect(stored.size).toBe(1)
    expect([...stored.values()][0]).toMatchObject({
      recorded_by_staff_id: '00000000-0000-4000-8000-000000000123',
      payment_method: 'cash', order_type: 'take_away', print_locally: true, expected_total_cents: 1400,
      notes: instructions,
      items: [{ menu_item_id: '00000000-0000-4000-8000-000000000111', quantity: 1,
        notes: 'Less rice',
        modifier_ids: ['00000000-0000-4000-8000-000000000222'] }],
    })

    // The next order is a fresh table round, not an edit of the pickup.
    await page.getByRole('button', { name: 'Reconciliation & print queue' }).click()
    await page.getByRole('button', { name: 'Dine-in', exact: true }).click()
    await page.getByRole('button', { name: /T1/ }).click()
    const nextNote = page.getByLabel('Special instructions for this order', { exact: true })
    await expect(nextNote).toHaveValue('')
    await nextNote.fill('Do not carry this forward')
    await page.getByRole('button', { name: 'Clear', exact: true }).click()
    await expect(nextNote).toHaveValue('')
    await page.getByRole('button', { name: 'Choose options for Fixture Chicken' }).click()
    await page.getByRole('radio', { name: /Extra egg/ }).check()
    await page.getByRole('button', { name: 'Add 1 · RM 14.00', exact: true }).click()
    await nextNote.fill('Serve together')
    await page.getByRole('button', { name: 'Company QR', exact: true }).click()
    await page.getByRole('button', { name: 'Charge RM 14.00', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Scan to pay' })).toContainText('Serve together')
    await page.getByRole('button', { name: 'Payment received', exact: true }).click()
    await expect.poll(() => stored.size).toBe(2)
    expect([...stored.values()][1]).toMatchObject({
      order_type: 'dine_in', payment_method: 'qr_pay', print_locally: false,
      table_id: '00000000-0000-4000-8000-000000000333', notes: 'Serve together',
    })
    await expect(nextNote).toHaveValue('')
    expect(errors).toEqual([])
  } finally {
    await context.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function addDish(page: Page) {
  await page.getByRole('button', { name: 'Choose options for Fixture Chicken' }).click()
  await page.getByRole('radio', { name: /Extra egg/ }).check()
  await page.getByRole('button', { name: 'Add 1 · RM 14.00', exact: true }).click()
}

test('Reconciliation only clears the unchanged sale that reserved the payment', async ({ page, context }) => {
  const { server, url, attempts } = await startPosFixture()
  try {
    await page.goto(url)
    const notes = page.getByLabel('Special instructions for this order', { exact: true })
    const name = page.getByLabel('Customer name')
    const queue = page.getByRole('button', { name: 'Reconciliation & print queue' })
    const charge = page.getByRole('button', { name: 'Charge RM 14.00', exact: true })
    await page.getByRole('button', { name: 'Take-away', exact: true }).click()
    await context.setOffline(true)
    await expect(page.getByText('Offline · new cash sales only')).toBeVisible()

    for (const scenario of ['unchanged', 'edited', 'replaced']) {
      await name.fill('Customer')
      await addDish(page)
      await notes.fill('Pack separately')
      await charge.click()
      await page.getByRole('dialog', { name: 'Collect cash' }).getByText('Close', { exact: true }).click()
      await expect(page.getByText('1 need review')).toBeVisible()
      if (scenario === 'edited') {
        await notes.fill('New instructions')
      } else if (scenario === 'replaced') {
        // An identical-looking replacement is still a separate sale.
        await page.getByRole('button', { name: 'Clear', exact: true }).click()
        await name.fill('Customer')
        await addDish(page)
        await notes.fill('Pack separately')
      }
      await queue.click()
      page.once('dialog', (dialog) => void dialog.accept())
      await page.getByRole('button', { name: 'Payment was received', exact: true }).click()
      await expect(page.getByText('1 need review')).toHaveCount(0)
      await expect(page.locator('#pos-reconciliation')).toContainText('Pack separately')
      await queue.click()
      if (scenario === 'unchanged') {
        await expect(notes).toHaveValue('')
        await expect(name).toHaveValue('')
        await expect(page.getByText('Tap dishes to add them.')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Charge RM 0.00' })).toBeDisabled()
      } else {
        await expect(notes).toHaveValue(scenario === 'edited' ? 'New instructions' : 'Pack separately')
        await expect(name).toHaveValue('Customer')
        await expect(charge).toBeEnabled()
        await page.getByRole('button', { name: 'Clear', exact: true }).click()
      }
    }
    await expect(page.getByText('3 pending sales', { exact: true })).toBeVisible()
    expect(attempts).toHaveLength(0)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('Table actions protect unsent dishes and instructions, including notes-only drafts', async ({ page }) => {
  const { server, url } = await startPosFixture()
  let closes = 0
  try {
    await page.route('**/api/pos/tables/*/close', async (route) => {
      expect(route.request().postDataJSON()).toEqual({ order_ids: ['table-round'] })
      closes++
      await route.fulfill(closes === 1
        ? { status: 409, json: { code: 'stale_close' } }
        : { json: { closed: 1 } })
    })
    await page.goto(url)
    const sale = page.getByRole('button', { name: 'Sale', exact: true })
    const tables = page.getByRole('button', { name: 'Tables', exact: true })
    const notes = page.getByLabel('Special instructions for this order', { exact: true })
    const table = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'T2' }) })
    const newOrder = table.getByRole('button', { name: 'New order' })
    const closeTable = table.getByRole('button', { name: 'Close table' })
    const modal = page.getByRole('dialog')
    await page.getByRole('button', { name: /T1/ }).click()
    await page.getByRole('button', { name: 'Fewer diners' }).click()
    await notes.fill('No peanuts')
    await tables.click()
    await table.getByRole('button', { name: 'View items for FIX-02' }).click()
    await expect(table).toContainText('Less rice')
    await expect(table).toContainText('Special instructions: Serve together')
    await newOrder.click()
    await expect(modal).toContainText('instructions')
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await sale.click()
    await expect(notes).toHaveValue('No peanuts')
    await expect(page.getByRole('button', { name: 'Fewer diners' })).toBeDisabled()
    await expect(page.getByText('T1', { exact: true })).toHaveCount(2)
    await tables.click()
    await newOrder.click()
    await modal.getByRole('button', { name: 'Discard and start' }).click()
    await expect(notes).toHaveValue('')
    await expect(page.getByText('T2', { exact: true })).toHaveCount(2)

    await addDish(page)
    await notes.fill('Serve last')
    for (const action of ['cancel', 'stale', 'success']) {
      await tables.click()
      await closeTable.click()
      await expect(modal).toContainText('still in the kitchen')
      await expect(modal).toContainText('instructions')
      await modal.getByRole('button', { name: action === 'cancel' ? 'Cancel' : 'Close table' }).click()
      await expect(modal).toHaveCount(0)
      await sale.click()
      if (action !== 'success') {
        await expect(notes).toHaveValue('Serve last')
        await expect(page.getByRole('button', { name: 'Charge RM 14.00' })).toBeEnabled()
      }
    }
    expect(closes).toBe(2)
    await expect(notes).toHaveValue('')
    await expect(page.getByText('Tap dishes to add them.')).toBeVisible()
    await expect(page.getByText('T2', { exact: true })).toHaveCount(1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
