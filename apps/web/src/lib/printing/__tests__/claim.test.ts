import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  env: { PRINT_JOBS_V2: true },
  rpcCalls: [] as Array<{ fn: string; args: unknown }>,
  ackCalls: [] as Array<[string, boolean, string | null, string | null]>,
  rpcData: [] as Array<Record<string, unknown>>,
  rpcError: null as { message: string } | null,
  printOrders: new Map<string, unknown>(),
  failRender: false,
}))

let autoPrintEnabled = true

vi.mock('@/lib/validators/env', () => ({ env: state.env }))

vi.mock('@/lib/supabase/server', () => ({
  getServiceClient: () => ({
    // The queue claim path only speaks RPC (store settings and the order are
    // mocked above). Any table scan through this client is a regression back
    // towards the deleted legacy order_events path, so make it loud.
    from: (table: string) => {
      throw new Error(`unexpected table scan in the claim path: ${table}`)
    },
    rpc: (fn: string, args: unknown) => {
      state.rpcCalls.push({ fn, args })
      return Promise.resolve({ data: state.rpcData, error: state.rpcError })
    },
  }),
}))

vi.mock('../store-settings', () => ({
  loadPrintStoreSettings: async () => readSettings(),
  loadPrintStoreSettingsCached: async () => readSettings(),
  charsPerLineFor: () => 48,
  DEFAULT_PRINT_STORE_SETTINGS: {},
}))

function readSettings() {
  return {
    storeName: 'Mad Krapow Subang Permai',
    address: '',
    phone: '',
    companyName: '',
    companyRegistration: '',
    footer: '',
    taxRatePercent: 6,
    paperWidth: '80',
    autoPrintEnabled,
  }
}

vi.mock('../order-loader', () => ({
  loadPrintOrder: async (_client: unknown, orderId: string) =>
    state.printOrders.get(orderId) ?? null,
}))

vi.mock('../dispatch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dispatch')>()
  return {
    ...actual,
    buildJobBytes: () => {
      if (state.failRender) throw new Error('render exploded')
      return new Uint8Array([0x1b, 0x40])
    },
  }
})

vi.mock('../ack', () => ({
  ackPrintJob: async (
    id: string,
    success: boolean,
    error: string | null,
    claimToken: string | null
  ) => {
    state.ackCalls.push([id, success, error, claimToken])
    return null
  },
}))

const { claimPendingJobs } = await import('../claim')

beforeEach(() => {
  state.env.PRINT_JOBS_V2 = true
  state.rpcCalls = []
  state.ackCalls = []
  state.rpcData = []
  state.rpcError = null
  state.printOrders = new Map()
  state.failRender = false
  autoPrintEnabled = true
})

describe('claimPendingJobs (PRINT_JOBS_V2)', () => {
  it('claims from the queue RPC and renders every claimed job', async () => {
    state.rpcData = [
      { id: 'job-1', order_id: 'order-1', job_type: 'kitchen_docket', claim_token: 'token-1' },
      { id: 'job-2', order_id: 'order-2', job_type: 'receipt', claim_token: 'token-2' },
    ]
    state.printOrders.set('order-1', { orderNumber: 'MK1' })
    state.printOrders.set('order-2', { orderNumber: 'MK2' })

    const jobs = await claimPendingJobs('bridge')

    expect(state.rpcCalls).toEqual([
      {
        fn: 'claim_print_jobs',
        args: {
          p_channel: 'bridge',
          p_limit: 3,
        },
      },
    ])
    expect(jobs).toEqual([
      {
        job_id: 'job-1',
        order_id: 'order-1',
        type: 'kitchen_docket',
        bytes: expect.any(String),
        claim_token: 'token-1',
      },
      {
        job_id: 'job-2',
        order_id: 'order-2',
        type: 'receipt',
        bytes: expect.any(String),
        claim_token: 'token-2',
      },
    ])
    expect(state.ackCalls).toEqual([])
  })

  it('acks a rendering failure with the claim token and omits the job from the response', async () => {
    state.rpcData = [
      { id: 'job-1', order_id: 'order-1', job_type: 'receipt', claim_token: 'token-1' },
    ]
    state.printOrders.set('order-1', { orderNumber: 'MK1' })
    state.failRender = true
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const jobs = await claimPendingJobs('staff')

      expect(jobs).toEqual([])
      expect(state.ackCalls).toEqual([['job-1', false, 'render exploded', 'token-1']])
      // The staff app leases one job at a time so a failed print never spends
      // the retry budget of another queued job.
      expect(state.rpcCalls).toEqual([
        { fn: 'claim_print_jobs', args: { p_channel: 'staff', p_limit: 1 } },
      ])
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('acks a missing order as a failure so the lease is not left hanging', async () => {
    state.rpcData = [
      { id: 'job-1', order_id: 'order-1', job_type: 'receipt', claim_token: 'token-1' },
    ]
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const jobs = await claimPendingJobs('bridge')

      expect(jobs).toEqual([])
      expect(state.ackCalls).toEqual([
        ['job-1', false, 'Order not found while rendering print job', 'token-1'],
      ])
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('does not claim or render when auto-printing is switched off', async () => {
    autoPrintEnabled = false
    const jobs = await claimPendingJobs('staff')
    expect(jobs).toEqual([])
    expect(state.rpcCalls).toEqual([])
  })
})

describe('claimPendingJobs (pause switch)', () => {
  it('claims nothing while PRINT_JOBS_V2 is off', async () => {
    state.env.PRINT_JOBS_V2 = false

    const jobs = await claimPendingJobs('bridge')

    expect(jobs).toEqual([])
    expect(state.rpcCalls).toEqual([])
    expect(state.ackCalls).toEqual([])
  })
})
