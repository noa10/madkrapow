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

import { NoticeBarSettingsCard } from './NoticeBarSettingsCard'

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
    (candidate) =>
      typeof candidate.props.onClick === 'function' &&
      /^(Save notice bar|Saving\.\.\.)$/.test(textOf(candidate.props.children as ReactNode))
  )[0]
  if (!element) throw new Error('no save button')
  return element
}

function byLabel(node: ReactNode, label: string): AnyElement {
  const element = findAll(node, (candidate) => candidate.props['aria-label'] === label)[0]
  if (!element) throw new Error(`no element labelled "${label}"`)
  return element
}

function render(): ReactNode {
  state.index = 0
  return NoticeBarSettingsCard() as ReactNode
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

const LOADED = {
  enabled: true,
  text: 'Fresh Thai street food',
  speedSeconds: 24,
  bgColor: '#00B14F',
  textColor: '#FFFFFF',
}

beforeEach(() => {
  state.values = []
  state.index = 0
  state.effect = undefined
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('NoticeBarSettingsCard', () => {
  it('loads the notice from the API without caching', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ success: true, settings: LOADED }) })

    const tree = await renderLoaded(fetchMock)

    expect(fetchMock).toHaveBeenCalledWith('/api/admin/notice-settings', {
      cache: 'no-store',
    })
    expect(byId(tree, 'notice-text').props.value).toBe(LOADED.text)
    expect(byId(tree, 'notice-speed').props.value).toBe(24)
    expect(byId(tree, 'notice-enabled').props.checked).toBe(true)
    expect(saveButton(tree).props.disabled).toBe(true)
  })

  it('patches only the field that changed', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, settings: LOADED }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          settings: { ...LOADED, text: 'New message' },
        }),
      })

    let tree: ReactNode = await renderLoaded(fetchMock)

    ;(byId(tree, 'notice-text').props.onChange as (e: unknown) => void)({
      target: { value: 'New message' },
    })
    tree = render()

    expect(saveButton(tree).props.disabled).toBe(false)
    ;(saveButton(tree).props.onClick as () => void)()
    await flush()

    expect(fetchMock).toHaveBeenLastCalledWith('/api/admin/notice-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'New message' }),
    })

    tree = render()
    expect(byId(tree, 'notice-text').props.value).toBe('New message')
    expect(textOf(tree)).toContain('Notice bar saved')
  })

  it('locks every control while a save is in flight', async () => {
    let release: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, settings: LOADED }) })
      .mockReturnValueOnce(pending)

    let tree: ReactNode = await renderLoaded(fetchMock)
    ;(byId(tree, 'notice-speed').props.onChange as (e: unknown) => void)({
      target: { value: '40' },
    })
    tree = render()
    ;(saveButton(tree).props.onClick as () => void)()
    tree = render()

    // An edit made mid-flight would be overwritten by the save response, so
    // every input must be inert until it lands.
    expect(byId(tree, 'notice-enabled').props.disabled).toBe(true)
    expect(byId(tree, 'notice-text').props.disabled).toBe(true)
    expect(byId(tree, 'notice-speed').props.disabled).toBe(true)
    expect(byId(tree, 'notice-bg').props.disabled).toBe(true)
    expect(byId(tree, 'notice-fg').props.disabled).toBe(true)
    expect(byLabel(tree, 'Background colour hex').props.disabled).toBe(true)
    expect(byLabel(tree, 'Text colour hex').props.disabled).toBe(true)
    expect(saveButton(tree).props.disabled).toBe(true)
    expect(textOf(tree)).toContain('Saving...')

    release({ ok: true, json: async () => ({ success: true, settings: { ...LOADED, speedSeconds: 40 } }) })
    await flush()

    tree = render()
    expect(byId(tree, 'notice-speed').props.disabled).toBe(false)
    expect(byId(tree, 'notice-speed').props.value).toBe(40)
  })

  it('shows the load failure instead of the form', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'Forbidden' }),
    })

    const tree = await renderLoaded(fetchMock)

    expect(textOf(tree)).toContain('Failed to load notice settings')
    expect(
      findAll(tree, (element) => typeof element.props.onClick === 'function')
    ).toHaveLength(0)
  })
})
