import { describe, expect, it, vi } from 'vitest'
import { isEmailConfirmed } from '../email-confirmation'

function clientWith(getUserById: ReturnType<typeof vi.fn>) {
  return { auth: { admin: { getUserById } } } as never
}

describe('isEmailConfirmed', () => {
  it('trusts the user object without an Auth lookup when it carries email_confirmed_at', async () => {
    const getUserById = vi.fn()

    const confirmed = await isEmailConfirmed(clientWith(getUserById), {
      id: 'user-1',
      email_confirmed_at: '2026-01-01T00:00:00Z',
    } as never)

    expect(confirmed).toBe(true)
    expect(getUserById).not.toHaveBeenCalled()
  })

  it('falls back to the Auth admin lookup when token claims omit email_confirmed_at', async () => {
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: 'user-1', email_confirmed_at: '2026-01-01T00:00:00Z' } },
      error: null,
    })

    const confirmed = await isEmailConfirmed(clientWith(getUserById), {
      id: 'user-1',
    } as never)

    expect(confirmed).toBe(true)
    expect(getUserById).toHaveBeenCalledWith('user-1')
  })

  it('rejects a user the Auth admin lookup reports as unconfirmed', async () => {
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: { id: 'user-1', email_confirmed_at: null } },
      error: null,
    })

    const confirmed = await isEmailConfirmed(clientWith(getUserById), {
      id: 'user-1',
    } as never)

    expect(confirmed).toBe(false)
  })

  it('fails closed when the Auth admin lookup returns an error', async () => {
    const getUserById = vi.fn().mockResolvedValue({
      data: { user: null },
      error: { message: 'lookup failed' },
    })

    const confirmed = await isEmailConfirmed(clientWith(getUserById), {
      id: 'user-1',
    } as never)

    expect(confirmed).toBe(false)
  })

  it('fails closed when the Auth admin lookup throws', async () => {
    const getUserById = vi.fn().mockRejectedValue(new Error('network down'))

    const confirmed = await isEmailConfirmed(clientWith(getUserById), {
      id: 'user-1',
    } as never)

    expect(confirmed).toBe(false)
  })
})
