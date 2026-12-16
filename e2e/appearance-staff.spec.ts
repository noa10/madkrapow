import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import tailwind from '@tailwindcss/postcss'
import postcss from 'postcss'
import { build } from 'vite'
import { APPEARANCE_BOOTSTRAP_SCRIPT } from '../apps/web/src/lib/appearance/theme'

test.use({ serviceWorkers: 'block' })

const screenshotDir = process.env.MADKRAPOW_STAFF_APPEARANCE_SCREENSHOTS
  ? path.resolve(process.env.MADKRAPOW_STAFF_APPEARANCE_SCREENSHOTS)
  : undefined

function foodIllustration(colors: string[]) {
  const [background, tray, food, garnish] = colors
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180">' +
    '<rect width="180" height="180" fill="' + background + '"/>' +
    '<ellipse cx="90" cy="99" rx="68" ry="59" fill="' + tray + '"/>' +
    '<ellipse cx="90" cy="91" rx="57" ry="48" fill="' + food + '"/>' +
    '<path d="M49 83c26-31 55-29 81-8M54 104c17-14 39-11 61-26M75 119c9-11 27-10 42-21" fill="none" stroke="' +
    garnish + '" stroke-width="8" stroke-linecap="round"/>' +
    '<path d="m55 67 6 4m62 39 7 4M86 60l3 7m9 50 6 5M51 111l9-4" fill="none" stroke="#f5d6a6" stroke-width="4" stroke-linecap="round"/>' +
    '</svg>'
}

const artwork: Record<string, string> = {
  'wok.svg': foodIllustration(['#592d24', '#c67a56', '#b76838', '#3e633d']),
  'tofu.svg': foodIllustration(['#604e2e', '#d9b370', '#bd813d', '#365e36']),
  'egg.svg': foodIllustration(['#87604a', '#d4b891', '#fff2d9', '#d29328']),
  'tea.svg': foodIllustration(['#9f714f', '#edbd8d', '#c27b47', '#f5e0bb']),
  'lime.svg': foodIllustration(['#526340', '#c4b783', '#87a04c', '#e4d58e']),
}

async function startStaffFixture() {
  const src = path.resolve('apps/web/src')
  const stubs = path.resolve('e2e/fixtures/appearance-staff-stubs.tsx')
  const globals = path.join(src, 'app/globals.css')
  const aliased = [
    '@/lib/supabase/client', '@/lib/admin/role-cache', '@/hooks/useKitchenOrders',
    '@/hooks/use-role-guard', '@/lib/pos/offline/shell', '@/lib/pos/offline/print', '@/lib/printing/client',
  ]
  const localHooks = {
    './hooks/usePosData': 'app/pos/page.tsx',
    './hooks/usePosOutbox': 'app/pos/page.tsx',
    './hooks/usePosSession': 'app/pos/page.tsx',
    './hooks/useKitchenOrderItems': 'app/admin/kitchen/page.tsx',
  } as const
  const virtual = '\0appearance-staff:'
  const weights = [400, 500, 600, 700, 800]
  const fontPath = path.dirname(require.resolve('@fontsource/plus-jakarta-sans/400.css', { paths: [src] }))
  const [{ css }, bundles, logo, photo, localFonts] = await Promise.all([
    readFile(globals, 'utf8').then(raw => postcss([tailwind({ base: src })]).process(raw, { from: globals })),
    build({
      configFile: false,
      logLevel: 'error',
      resolve: { alias: [
        ...aliased.map(find => ({ find, replacement: stubs })),
        { find: '@/components/admin/NewOrderAlert', replacement: virtual + 'unused-alert' },
        { find: 'next/link', replacement: virtual + 'link' },
        { find: 'next/image', replacement: virtual + 'image' },
        { find: 'next/navigation', replacement: stubs },
        { find: '@', replacement: src },
        { find: 'react-dom/client', replacement: require.resolve('react-dom/client', { paths: [src] }) },
      ] },
      plugins: [{
        name: 'appearance-staff-fixtures',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id.startsWith(virtual)) return id
          const owner = localHooks[id as keyof typeof localHooks]
          if (owner && importer === path.join(src, owner)) return stubs
          return null
        },
        load(id) {
          if (id === virtual + 'link') return 'export { FixtureLink as default } from ' + JSON.stringify(stubs)
          if (id === virtual + 'image') return 'export { FixtureImage as default } from ' + JSON.stringify(stubs)
          // This alert is not mounted on the Kitchen route. Never bundle its live subscription.
          if (id === virtual + 'unused-alert') return 'export function NewOrderAlert() { throw new Error("No live alerts in staff appearance fixtures") }'
          return null
        },
      }],
      define: { 'process.env.NODE_ENV': '"production"' },
      build: { write: false, lib: { entry: 'e2e/fixtures/appearance-staff.tsx', name: 'StaffAppearanceFixture', formats: ['iife'] } },
    }),
    readFile('apps/web/public/madkrapow-logo.webp'),
    readFile('apps/web/public/hero-wok-kra-pao.jpg'),
    Promise.all(weights.map(async weight => [
      '/staff-font-' + weight + '.woff2',
      await readFile(path.join(fontPath, 'files', 'plus-jakarta-sans-latin-' + weight + '-normal.woff2')),
    ] as const)),
  ])
  const fonts = new Map(localFonts)
  const fontCss = weights.map(weight =>
    '@font-face{font-family:"Plus Jakarta Sans";font-style:normal;font-weight:' + weight +
    ';font-display:swap;src:url("/staff-font-' + weight + '.woff2") format("woff2")}',
  ).join('\n')
  if (!Array.isArray(bundles)) throw new Error('Expected staff fixture library bundle')
  const bundle = bundles[0].output.find(asset => asset.type === 'chunk')
  if (!bundle || bundle.type !== 'chunk') throw new Error('Missing staff fixture bundle')

  const attemptedIntegration: string[] = []
  const server = createServer((request, response) => {
    const url = request.url ?? ''
    if (request.method !== 'GET' || url.startsWith('/api/')) {
      attemptedIntegration.push(url)
      response.writeHead(403).end()
    } else if (url === '/pos' || url === '/admin/kitchen') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(
        '<!doctype html><html lang="en" data-theme="light" data-appearance="light"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<script>' + APPEARANCE_BOOTSTRAP_SCRIPT + '</script><link rel="stylesheet" href="/staff.css">' +
        '</head><body class="font-body antialiased"><div id="root"></div><script src="/staff.js"></script></body></html>',
      )
    } else if (url === '/staff.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(bundle.code)
    } else if (url === '/staff.css') {
      response.writeHead(200, { 'Content-Type': 'text/css' }).end(css + '\n' + fontCss)
    } else if (fonts.has(url)) {
      response.writeHead(200, { 'Content-Type': 'font/woff2' }).end(fonts.get(url))
    } else if (url === '/madkrapow-logo.webp') {
      response.writeHead(200, { 'Content-Type': 'image/webp' }).end(logo)
    } else if (url === '/hero-wok-kra-pao.jpg') {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(photo)
    } else if (url.startsWith('/preview-art/')) {
      const image = artwork[url.slice('/preview-art/'.length)]
      if (image) response.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end(image)
      else response.writeHead(404).end()
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    attemptedIntegration,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

let fixture: Awaited<ReturnType<typeof startStaffFixture>>

test.beforeAll(async () => { fixture = await startStaffFixture() })
test.afterAll(async () => { await fixture?.close() })

async function visit(page: Page, route: string) {
  const escaped: string[] = []
  await page.context().route('**/*', async request => {
    const url = new URL(request.request().url())
    if (url.origin === fixture.origin) return request.continue()
    escaped.push(url.origin)
    return request.abort()
  })
  await page.goto(fixture.origin + route)
  return escaped
}
async function appearance(page: Page, expected: 'light' | 'dark') {
  await expect(page.locator('html')).toHaveAttribute('data-theme', expected)
  if (expected === 'light') {
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 247, 242)')
  }
}
async function capture(page: Page, filename: string) {
  if (!screenshotDir) return
  await mkdir(screenshotDir, { recursive: true })
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})))
  })
  await page.mouse.move(4, 4)
  await page.screenshot({ path: path.join(screenshotDir, filename), animations: 'disabled' })
}

test('Counter POS defaults to Light on a dark OS and preserves the synthetic sale while switching themes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1050 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const escaped = await visit(page, '/pos')
  await expect(page.getByRole('heading', { name: 'Counter POS' })).toBeVisible()
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true)
  await appearance(page, 'light')
  const picker = page.getByRole('combobox', { name: 'Appearance' })
  await expect(picker).toBeVisible()
  await page.getByRole('button', { name: /^T1 4 seats$/ }).click()
  await page.getByRole('button', { name: 'Add Basil Chicken Rice to the sale' }).click()
  await expect(page.getByRole('button', { name: 'Charge RM 14.50' })).toBeEnabled()
  await expect(page.getByText('Basil Chicken Rice', { exact: true })).toHaveCount(2)
  await capture(page, 'counter-pos-light.png')
  await picker.selectOption('dark')
  await appearance(page, 'dark')
  await expect(page.getByText('Basil Chicken Rice', { exact: true })).toHaveCount(2)
  await capture(page, 'counter-pos-dark.png')
  await page.reload()
  await appearance(page, 'dark')
  expect(escaped).toEqual([])
  expect(fixture.attemptedIntegration).toEqual([])
})

test('Kitchen appearance remains reachable to the kitchen role without exposing admin Settings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1460 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const escaped = await visit(page, '/admin/kitchen')
  await expect(page.getByRole('heading', { name: 'Kitchen Display' })).toBeVisible()
  await expect(page.getByText('3 active orders')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  await appearance(page, 'light')
  await capture(page, 'kitchen-light.png')

  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Appearance' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Color theme' }).selectOption('dark')
  await appearance(page, 'dark')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible()
  await page.reload()
  await appearance(page, 'dark')
  await expect(page.getByRole('heading', { name: 'Kitchen Display' })).toBeVisible()
  await capture(page, 'kitchen-dark.png')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'More' }).click()
  const more = page.getByRole('dialog', { name: 'More' })
  await more.getByRole('combobox', { name: 'Appearance' }).selectOption('light')
  await appearance(page, 'light')
  await expect(page.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  expect(escaped).toEqual([])
  expect(fixture.attemptedIntegration).toEqual([])
})
