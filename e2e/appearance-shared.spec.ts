import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import tailwind from '@tailwindcss/postcss'
import postcss from 'postcss'
import { build } from 'vite'
import { APPEARANCE_BOOTSTRAP_SCRIPT, APPEARANCE_STORAGE_KEY } from '../apps/web/src/lib/appearance/theme'

async function startFixture() {
  const src = path.resolve('apps/web/src')
  const globals = path.join(src, 'app/globals.css')
  const [{ css }, bundles] = await Promise.all([
    readFile(globals, 'utf8').then(raw => postcss([tailwind({ base: src })]).process(raw, { from: globals })),
    build({
      configFile: false, envFile: false, publicDir: false, logLevel: 'error',
      resolve: { alias: [
        { find: '@', replacement: src },
        { find: 'react-dom/client', replacement: require.resolve('react-dom/client', { paths: [src] }) },
      ] },
      define: { 'process.env.NODE_ENV': '"production"' },
      build: { write: false, lib: {
        entry: 'e2e/fixtures/appearance-shared.tsx', name: 'SharedAppearanceFixture', formats: ['iife'],
      } },
    }),
  ])
  const bundle = Array.isArray(bundles) && bundles[0].output.find(asset => asset.type === 'chunk')
  if (!bundle || bundle.type !== 'chunk') throw new Error('Missing shared appearance fixture bundle')

  // No providers or app backend. The test also verifies the fixed inline boot
  // script under a strict script policy without allowing arbitrary inline JS.
  const hash = createHash('sha256').update(APPEARANCE_BOOTSTRAP_SCRIPT).digest('base64')
  const server = createServer((req, res) => {
    if (req.method !== 'GET') return res.writeHead(405).end()
    switch (req.url) {
      case '/':
        return res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'self' 'sha256-" + hash + "'; style-src 'self' 'unsafe-inline'",
        }).end(
          '<!doctype html><html lang="en" data-theme="light" data-appearance="light"><head>' +
          '<meta charset="utf-8"><script>' + APPEARANCE_BOOTSTRAP_SCRIPT +
          '</script><link rel="stylesheet" href="/fixture.css"></head><body>' +
          '<div id="root"></div><script src="/fixture.js"></script></body></html>',
        )
      case '/fixture.css': return res.writeHead(200, { 'Content-Type': 'text/css' }).end(css)
      case '/fixture.js': return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.code)
      default: return res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    origin: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  }
}

let fixture: Awaited<ReturnType<typeof startFixture>>
test.beforeAll(async () => { fixture = await startFixture() })
test.afterAll(async () => { await fixture?.close() })

for (const theme of ['light', 'dark'] as const) {
  test(`shared fields, feedback and keyboard states work in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light', reducedMotion: 'reduce' })
    if (theme === 'dark') await page.addInitScript(key => localStorage.setItem(key, 'dark'), APPEARANCE_STORAGE_KEY)
    let blockBundle = theme === 'dark'
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      return url.origin !== fixture.origin || (blockBundle && url.pathname === '/fixture.js')
        ? route.abort()
        : route.continue()
    })
    await page.goto(fixture.origin)
    // Verify the hashed head script before the client bundle can restore it.
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    if (blockBundle) {
      blockBundle = false
      await page.reload()
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const cash = page.getByText('Cash', { exact: true })
    await expect(cash).toBeVisible()
    await expect(page.getByText('Self Pickup', { exact: true })).toBeVisible()
    if (theme === 'light') await expect(cash).toHaveCSS('color', 'rgb(36, 93, 68)')

    const select = page.getByRole('combobox', { name: 'Synthetic choices' })
    await expect(select).toHaveAttribute('aria-invalid', 'true', { timeout: 1500 })
    await select.selectOption('two')
    await expect(select).toHaveValue('two')
    if (theme === 'light') {
      await expect(select).toHaveCSS('border-top-color', 'rgb(159, 33, 59)')
      await expect(page.getByRole('textbox', { name: 'Synthetic invalid field' })).toHaveCSS('border-top-color', 'rgb(159, 33, 59)')
      await expect(page.getByRole('textbox', { name: 'Synthetic invalid notes' })).toHaveCSS('border-top-color', 'rgb(159, 33, 59)')
    }

    await page.getByText('Synthetic checkbox', { exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Synthetic checkbox' })).toBeChecked()
    await expect(page.getByTestId('sample-checkbox').locator('svg')).toHaveCSS('opacity', '1')

    await page.keyboard.press('Tab')
    const toggle = page.getByRole('checkbox', { name: 'Synthetic switch' })
    await expect(toggle).toBeFocused()
    await expect(page.getByTestId('sample-switch').locator('label > span').last()).not.toHaveCSS('box-shadow', 'none')
    await page.keyboard.press('Space')
    await expect(toggle).toBeChecked()

    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Focus for help' })).toBeFocused()
    await expect(page.getByRole('tooltip')).toHaveCSS('opacity', '1')
    await expect(page.getByTestId('sample-skeleton')).toHaveCSS('animation-name', 'none')

    await page.getByRole('button', { name: 'Open sample menu' }).click()
    const destructive = page.getByRole('menuitem', { name: 'Remove sample option' })
    await expect(destructive).toBeVisible()
    if (theme === 'light') await expect(destructive).toHaveCSS('color', 'rgb(159, 33, 59)')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Open confirmation' }).click()
    const dialog = page.getByRole('dialog', { name: 'Confirm synthetic setting' })
    await expect(dialog).toHaveAccessibleDescription('Nothing will be sent.')
    const note = dialog.getByRole('textbox', { name: 'Note' })
    await note.fill('x')
    await expect(note).toHaveAttribute('aria-invalid', 'true')
    await expect(note).toHaveAccessibleDescription('2 more characters required')
    await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled()
    await note.fill('synthetic')
    await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await page.getByRole('button', { name: 'Show synthetic warning' }).click()
    const toast = page.getByRole('alert').filter({ hasText: 'Synthetic warning' })
    await expect(toast).toBeVisible()
    if (theme === 'light') {
      await expect(toast).toHaveCSS('background-color', 'rgb(255, 241, 218)')
      await expect(toast.getByRole('button', { name: 'Review sample' })).toHaveCSS('color', 'rgb(117, 71, 6)')
    }
    await toast.getByRole('button', { name: 'Dismiss notification' }).click()
    await expect(toast).toBeHidden()
  })
}
