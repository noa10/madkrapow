import { expect, test, type Locator } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import { build } from 'vite'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

test('Review sale preserves taps and cart contents without charging during swipes', async ({ page }) => {
  const src = path.resolve('apps/web/src')
  const from = path.join(src, 'app/globals.css')
  const { css } = await postcss([tailwind({ base: src })]).process(await readFile(from, 'utf8'), { from })
  const bundles = await build({
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@': src, 'react-dom/client': require.resolve('react-dom/client', { paths: [src] }) } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      lib: { entry: 'e2e/fixtures/pos-sale.tsx', name: 'SaleFixture', formats: ['iife'] },
    },
  })
  if (!Array.isArray(bundles)) throw new Error('Expected a sale fixture library bundle')
  await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: bundles[0].output[0].code })
  const client = await page.context().newCDPSession(page)
  const trigger = page.getByRole('button', { name: /Review sale/ })
  const dialog = page.getByRole('dialog')
  const charge = dialog.getByRole('button', { name: /Charge/ })
  const plus = dialog.getByRole('button', { name: 'Add one Dish 0' })

  async function pull(target: Locator, distance: number) {
    await expect(target).toBeInViewport()
    const box = (await target.boundingBox())!
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ ...point, y: point.y + distance }],
    })
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }

  await trigger.tap()
  const instructions = dialog.getByLabel('Special instructions for this order')
  await instructions.fill('No cutlery')
  await pull(instructions, 120)
  await expect(dialog).toBeVisible()
  await plus.evaluate(button => {
    document.addEventListener('touchstart', event => {
      const { clientX, clientY, identifier } = (event as TouchEvent).touches[0]
      const touch = new Touch({ target: button, identifier, clientX, clientY: clientY + 7 })
      const move = new TouchEvent('touchmove', { touches: [touch], bubbles: true, cancelable: true })
      button.dispatchEvent(move)
    }, { once: true })
  })
  await pull(plus, 7)
  await expect(charge).toHaveText('Charge RM 25.00')
  await charge.scrollIntoViewIfNeeded()
  const body = dialog.locator(':scope > div')
  const initial = await body.evaluate(element => element.scrollTop)
  expect(initial).toBeGreaterThan(120)
  await pull(dialog.getByText('Dish 23', { exact: true }), 120)
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeLessThan(initial)
  await expect(dialog).toBeVisible()
  await charge.scrollIntoViewIfNeeded()
  await pull(charge, 120)
  await expect(dialog).toBeHidden()
  await trigger.tap()
  await expect(plus).toBeVisible()
  await expect(instructions).toHaveValue('No cutlery')
  await expect(charge).toHaveText('Charge RM 25.00')
  await expect(page.locator('output')).toHaveText('0')
})
