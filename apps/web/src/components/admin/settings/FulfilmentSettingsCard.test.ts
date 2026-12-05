import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'

/**
 * apps/web has no DOM test stack: the card is called directly and its element
 * tree is walked. Hooks are faked so the card's own state survives a manual
 * re-render, while child components (Card, Switch, ...) are never invoked.
 */
const state = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effect: undefined as (() => void | (() => void)) | undefined,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (initial: unknown) => {
    const index = state.index++
    if (!(index in state.values)) {
      state.values[index] =
        typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    return [
      state.values[index],
      (value: unknown) => {
        state.values[index] = value
      },
    ]
  },
  useEffect: (effect: () => void | (() => void)) => {
    state.effect = effect
  },
}))

import { FulfilmentSettingsCard } from './FulfilmentSettingsCard'

type AnyElement = ReactElement<Record<string, unknown>>

function findAll(
  node: ReactNode,
  predicate: (element: AnyElement) => boolean
): AnyElement[] {
  const found: AnyElement[] = []
  const visit = (child: ReactNode) => {
    Children.forEach(child, (item) => {
      if (!isValidElement(item)) return
      const element = item as AnyElement
      if (predicate(element)) found.push(element)
      visit(element.props.children as ReactNode)
    })
  }
  visit(node)
  return found
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  if (isValidElement(node)) {
    return textOf((node.props as { children?: ReactNode }).children)
  }
  return ''
}

function byId(node: ReactNode, id: string): AnyElement {
  const element = findAll(node, (candidate) => candidate.props.id === id)[0]
  if (!element) throw new Error(`no element with id "${id}"`)
  return element
}

function saveButton(node: ReactNode): AnyElement {
  const element = findAll(
    node,
    (candidate) => typeof candidate.props.onClick === 'function'
  )[0]
  if (!element) throw new Error('no save button')
  return element
}

function render(): ReactNode {
  state.index = 0
  return FulfilmentSettingsCard() as ReactNode
}

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

async function renderLoaded(fetchMock: ReturnType<typeof vi.fn>): Promise<ReactNode> {
  vi.stubGlobal('fetch', fetchMock)
  render()
  expect(state.effect).toBeDefined()
  state.effect!()
  await flush()
  return render()
}

const LOADED = { pickup_enabled: true, delivery_enabled: false }

beforeEach(() => {
  state.values = []
  state.index = 0
  state.effect = undefined
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('FulfilmentSettingsCard', () => {
  it('loads the switches from the API without caching', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...LOADED }) })

    const tree = await renderLoaded(fetchMock)

    expect(fetchMock).toHaveBeenCalledWith('/api/admin/fulfilment-settings', {
      cache: 'no-store',
    })
    expect(byId(tree, 'fulfilment-pickup').props.checked).toBe(true)
    expect(byId(tree, 'fulfilment-delivery').props.checked).toBe(false)
    expect(saveButton(tree).props.disabled).toBe(true)
  })

  it('saves only the switch that changed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...LOADED }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          settings: { pickup_enabled: true, delivery_enabled: true },
        }),
      })

    let tree: ReactNode = await renderLoaded(fetchMock)

    ;(byId(tree, 'fulfilment-delivery').props.onCheckedChange as (value: boolean) => void)(true)
    tree = render()

    expect(saveButton(tree).props.disabled).toBe(false)
    ;(saveButton(tree).props.onClick as () => void)()
    await flush()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/fulfilment-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delivery_enabled: true }),
    })

    tree = render()
    expect(byId(tree, 'fulfilment-delivery').props.checked).toBe(true)
    expect(textOf(tree)).toContain('Fulfilment settings saved')
  })

  it('refuses to save with both methods off', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...LOADED }) })

    let tree: ReactNode = await renderLoaded(fetchMock)

    ;(byId(tree, 'fulfilment-pickup').props.onCheckedChange as (value: boolean) => void)(false)
    tree = render()

    expect(saveButton(tree).props.disabled).toBe(true)
    expect(textOf(tree)).toContain('Keep at least one option on')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shows the load failure instead of the form', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'Forbidden' }),
    })

    const tree = await renderLoaded(fetchMock)

    expect(textOf(tree)).toContain('Failed to load fulfilment settings')
    expect(findAll(tree, (element) => typeof element.props.onClick === 'function')).toHaveLength(0)
  })
})
