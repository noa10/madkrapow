import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import tailwind from '@tailwindcss/postcss'
import postcss from 'postcss'
import { build } from 'vite'
import { APPEARANCE_BOOTSTRAP_SCRIPT, APPEARANCE_STORAGE_KEY } from '../apps/web/src/lib/appearance/theme'
import { fixtureReadApi, fixtureState } from './fixtures/appearance-admin-data'

const routes = [
  ['/admin', 'Dashboard'],
  ['/admin/analytics', 'Analytics'],
  ['/admin/analytics/reports', 'Sales Reports'],
  ['/admin/employees', 'Employees'],
  ['/admin/employees/preview-employee', 'Edit Employee'],
  ['/admin/employees/new', 'New Employee'],
  ['/admin/grabfood', 'GrabFood Channel'],
  ['/admin/menu', 'Menu management'],
  ['/admin/menu/items/preview-dish', 'Edit Menu Item'],
  ['/admin/menu/items/new', 'Add New Menu Item'],
  ['/admin/orders', 'Orders'],
  ['/admin/orders/preview-order', 'MK-042'],
  ['/admin/printing', 'Printing'],
  ['/admin/promos', 'Promotions'],
  ['/admin/settings', 'Settings'],
  ['/admin/tables', 'Tables'],
] as const
const pages = new Set([...routes.map(([route]) => route), '/admin/fixture-loading'])

async function startAdminFixture() {
  const src = path.resolve('apps/web/src')
  const stubs = path.resolve('e2e/fixtures/appearance-admin-stubs.tsx')
  const globals = path.join(src, 'app/globals.css')
  const aliases = [
    '@/lib/supabase/client', '@/lib/supabase/server', '@/lib/admin/role-cache', '@/lib/validators/env',
    '@/lib/printing/client', '@/components/admin/settings/HubboPosHealthCard',
  ]
  const virtual = '\0appearance-admin:'
  const [{ css }, bundles, logo] = await Promise.all([
    readFile(globals, 'utf8').then(raw => postcss([tailwind({ base: src })]).process(raw, { from: globals })),
    build({
      configFile: false, envDir: false, publicDir: false, logLevel: 'error',
      resolve: { alias: [
        ...aliases.map(find => ({ find, replacement: stubs })),
        { find: 'next/link', replacement: virtual + 'FixtureLink' },
        { find: 'next/image', replacement: virtual + 'FixtureImage' },
        { find: 'next/dynamic', replacement: virtual + 'FixtureDynamic' },
        { find: 'next/navigation', replacement: stubs },
        { find: '@', replacement: src },
        { find: 'react-dom/client', replacement: require.resolve('react-dom/client', { paths: [src] }) },
      ] },
      plugins: [{
        name: 'appearance-admin-standins',
        resolveId(id) { return id.startsWith(virtual) ? id : null },
        load(id) {
          if (id.startsWith(virtual)) return 'export { ' + id.slice(virtual.length) + ' as default } from ' + JSON.stringify(stubs)
          return null
        },
      }],
      define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_URL': 'undefined' },
      build: { write: false, lib: { entry: 'e2e/fixtures/appearance-admin-preview.tsx', name: 'AdminAppearanceFixture', formats: ['iife'] } },
    }),
    readFile('apps/web/public/madkrapow-logo.webp'),
  ])
  if (!Array.isArray(bundles)) throw new Error('Expected admin appearance fixture bundle')
  const bundle = bundles[0].output.find(asset => asset.type === 'chunk')
  if (!bundle || bundle.type !== 'chunk') throw new Error('Missing admin appearance fixture browser bundle')
  const attempts: string[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname
    if (request.method !== 'GET') {
      attempts.push(request.method + ' ' + pathname)
      response.writeHead(403).end()
    } else if (pages.has(pathname)) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
        '<!doctype html><html lang="en" data-theme="light" data-appearance="light"><head>' +
        '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<script>' + APPEARANCE_BOOTSTRAP_SCRIPT + '</script><link rel="stylesheet" href="/fixture.css">' +
        '</head><body class="font-body antialiased"><div id="root"></div><script src="/fixture.js"></script></body></html>',
      )
    } else if (pathname === '/fixture.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(bundle.code)
    } else if (pathname === '/fixture.css') {
      response.writeHead(200, { 'Content-Type': 'text/css' }).end(css)
    } else if (pathname === '/madkrapow-logo.webp') {
      response.writeHead(200, { 'Content-Type': 'image/webp' }).end(logo)
    } else if (pathname.startsWith('/api/')) {
      const variant = fixtureState(new URL(request.headers.referer ?? '/', 'http://127.0.0.1'))
      const data = fixtureReadApi(pathname, variant)
      if (data === undefined) attempts.push(pathname)
      const code = data === undefined ? 404 : variant === 'error' ? 503 : 200
      response.writeHead(code, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(code === 200 ? data : { error: 'Fixture read unavailable' }))
    } else {
      response.writeHead(404).end()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    attempts,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

let fixture: Awaited<ReturnType<typeof startAdminFixture>>
test.beforeAll(async () => { fixture = await startAdminFixture() })
test.afterAll(async () => { await fixture?.close() })

async function supervise(page: Page, theme: 'light' | 'dark') {
  const unexpected: string[] = []
  page.on('pageerror', error => {
    unexpected.push(error.message)
    console.error('[admin appearance fixture]', error.message)
  })
  await page.context().route('**/*', async request => {
    const origin = new URL(request.request().url()).origin
    if (origin === fixture.origin) return request.continue()
    unexpected.push('External origin: ' + origin)
    return request.abort()
  })
  await page.addInitScript(({ key, preference }) => localStorage.setItem(key, preference), {
    key: APPEARANCE_STORAGE_KEY, preference: theme,
  })
  return unexpected
}

async function open(page: Page, route: string, theme: 'light' | 'dark') {
  await page.goto(fixture.origin + route)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  if (theme === 'light') await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 247, 242)')
  await expect(page.getByRole('main')).toBeVisible()
}

for (const theme of ['light', 'dark'] as const) {
  test('admin route families and read-only interactions in ' + theme, async ({ page }) => {
    const unexpected = await supervise(page, theme)
    for (const [route, heading] of routes) {
      await test.step(route, async () => {
        await open(page, route, theme)
        await expect(page.getByRole('main').getByRole('heading', { name: heading, exact: true }).first()).toBeVisible()
        if (route === '/admin/menu/items/new') await expect(page.getByPlaceholder('e.g., Pad Thai')).toBeVisible()
        if (route === '/admin/menu/items/preview-dish') await expect(page.getByPlaceholder('e.g., Pad Thai')).toHaveValue('Fixture basil rice')
        if (route === '/admin/printing') await expect(page.getByText('Needs attention', { exact: true })).toBeVisible()
        if (route === '/admin/settings') {
          await expect(page.getByRole('group', { name: 'Color theme' })).toBeVisible()
          await expect(page.getByText('Business hours', { exact: true })).toBeVisible()
          await page.getByRole('button', { name: 'Edit business hours' }).click()
          await expect(page.getByRole('dialog')).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)
        }
      })
    }
    await page.getByRole('button', { name: 'Add table' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // Emulate print CSS without invoking window.print or any bridge.
    await page.emulateMedia({ media: 'print' })
    await expect(page.getByRole('heading', { name: 'Mad Krapow — Table QR Codes' })).toBeVisible()
    await page.emulateMedia({ media: 'screen' })
    await open(page, '/admin/promos', theme)
    await page.getByRole('button', { name: 'New Promotion' }).click()
    await expect(page.getByText('Promo Code *', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText('Promo Code *', { exact: true })).toHaveCount(0)
    expect(unexpected).toEqual([])
    expect(fixture.attempts).toEqual([])
  })

  test('admin loading, empty/error and mobile permissions in ' + theme, async ({ page }) => {
    const unexpected = await supervise(page, theme)
    await open(page, '/admin/fixture-loading', theme)
    await expect(page.getByRole('main').locator('.animate-pulse').first()).toBeVisible()
    for (const [route, content] of [
      ['/admin/employees?fixture=empty', 'No employees yet'],
      ['/admin/employees?fixture=error', 'Fixture read unavailable'],
      ['/admin/menu?fixture=empty', 'No menu items yet'],
      ['/admin/orders/preview-order?fixture=error', 'Fixture read unavailable'],
      ['/admin/printing?fixture=empty', /Print queue V2 is paused/],
      ['/admin/tables?fixture=error', /Failed to load tables/],
    ] as const) {
      await test.step(route, async () => {
        await open(page, route, theme)
        await expect(page.getByRole('main').getByText(content, { exact: true })).toBeVisible()
      })
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await open(page, '/admin?staff=cashier', theme)
    await page.getByRole('button', { name: 'More' }).click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await expect(sheet.getByRole('button', { name: theme === 'dark' ? 'Switch to Light' : 'Switch to Dark', exact: true })).toBeEnabled()
    await expect(sheet.getByRole('button', { name: 'Personal Settings', exact: true })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'System', exact: true })).toHaveCount(0)
    await expect(sheet.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
    await expect(sheet.getByRole('link', { name: 'Employees', exact: true })).toHaveCount(0)
    expect(unexpected).toEqual([])
    expect(fixture.attempts).toEqual([])
  })
}
