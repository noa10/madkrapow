'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { pruneCompletedSales, putDraft, salesForStaff, updateSale } from '@/lib/pos/offline/db'
import {
  adaptSyncResult, classifySyncResponse, confirmCash, type PosLocalSale,
  type PosPrintJob, type PosPrintType,
} from '@/lib/pos/offline/model'
import {
  automaticLocalPrintingConfigured, fillBrowserPrint, queryOfflinePrint, submitOfflinePrint,
  type BridgeStatus,
} from '@/lib/pos/offline/print'

const TICK_MS = 3500
const localJobState = (status: BridgeStatus) => {
  if (status === 'sent') return 'sent' as const
  if (status === 'failed') return 'failed' as const
  // A missing ledger could mean the bridge or spool was replaced. Once
  // handing off was possible, absence is not proof no physical copy exists.
  if (status === 'absent') return 'uncertain' as const
  if (status === 'sending') return 'sending' as const
  return 'uncertain' as const
}

export function usePosOutbox(staffId: string | undefined, online: boolean) {
  const [state, setState] = useState<{ owner?: string; sales: PosLocalSale[]; problem?: string }>({ sales: [] })
  const syncing = useRef(false)
  const printing = useRef(false)
  const retry = useRef({ failures: 0, at: 0 })
  const owner = useRef<string | undefined>(undefined)
  useEffect(() => { owner.current = staffId }, [staffId])

  const reload = useCallback(async () => {
    if (!staffId) return
    try {
      const sales = await salesForStaff(staffId)
      if (owner.current === staffId) {
        setState((previous) => ({
          owner: staffId, sales, problem: previous.owner === staffId ? previous.problem : undefined,
        }))
      }
    } catch {
      if (owner.current === staffId) {
        setState({ owner: staffId, sales: [], problem: 'Local POS storage could not be opened.' })
      }
    }
  }, [staffId])

  const problem = useCallback((message?: string) => {
    if (owner.current === staffId) setState((previous) => ({ ...previous, owner: staffId, problem: message }))
  }, [staffId])

  const sync = useCallback(async (now = false) => {
    if (now) retry.current = { failures: 0, at: 0 }
    if (!staffId || !online || syncing.current || Date.now() < retry.current.at) return
    syncing.current = true
    try {
      const sales = await salesForStaff(staffId)
      for (const sale of sales) {
        if (owner.current !== staffId || !navigator.onLine) break
        if (sale.status !== 'pending' || !sale.request) continue
        const result = await (async () => {
          try {
            const response = await fetch('/api/pos/orders', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(sale.request),
              signal: AbortSignal.timeout(10_000),
            })
            const body = await response.json().catch(() => null)
            return classifySyncResponse(response.status, body, sale.draft)
          } catch {
            return { kind: 'retry' } as const
          }
        })()

        if (result.kind === 'retry' || result.kind === 'reauth') {
          const failures = retry.current.failures + 1
          retry.current = { failures, at: Date.now() + Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)) }
          problem(result.kind === 'reauth'
            ? 'Sign back in as this cashier to send the saved sales.'
            : 'Server could not confirm the sale yet. The POS will retry.')
          break
        }

        await updateSale(sale.id, staffId, (current) => adaptSyncResult(current, result))
        retry.current = { failures: 0, at: 0 }
        problem(undefined)
      }
    } catch {
      problem('Could not read or update the local queue. Sales have not been cleared.')
    } finally {
      syncing.current = false
      await reload()
    }
  }, [online, problem, reload, staffId])

  const updateJob = useCallback(async (
    id: string, type: PosPrintType, change: (current: PosPrintJob) => PosPrintJob,
  ) => {
    if (!staffId || owner.current !== staffId) return null
    return updateSale(id, staffId, (sale) => ({
      ...sale,
      jobs: sale.jobs.map((job) => job.type === type ? change(job) : job),
    }))
  }, [staffId])

  const print = useCallback(async () => {
    if (!staffId || !automaticLocalPrintingConfigured() || printing.current) return
    printing.current = true
    try {
      const sales = await salesForStaff(staffId)
      for (const sale of sales) {
        for (const job of sale.jobs) {
          if (owner.current !== staffId) return
          if (job.state === 'sent' || job.state === 'failed' || job.browser) continue
          // Persist the start of the attempt before sending anything. When a
          // tab or bridge dies between handoff and acknowledgement, look up
          // the same durable key first, never generate a new print attempt.
          if (job.state === 'ready') {
            let ownsAttempt = false
            const claimed = await updateJob(sale.id, job.type, (current) => {
              if (current.state !== 'ready' || current.browser) return current
              ownsAttempt = true
              return { ...current, state: 'sending' }
            })
            const current = claimed?.jobs.find((j) => j.type === job.type)
            if (!ownsAttempt || !current || current.browser || current.state !== 'sending') continue
            const status = await submitOfflinePrint(sale, job.type, current.recoveryId)
            await updateJob(sale.id, job.type, (latest) =>
              latest.recoveryId === current.recoveryId && !latest.browser && latest.state === 'sending'
                ? { ...latest, state: localJobState(status) } : latest,
            )
          } else {
            const status = await queryOfflinePrint(sale, job.type, job.recoveryId)
            await updateJob(sale.id, job.type, (latest) => {
              if (latest.recoveryId !== job.recoveryId || latest.browser ||
                  (latest.state !== 'sending' && latest.state !== 'uncertain')) return latest
              return { ...latest, state: localJobState(status) }
            })
          }
        }
      }
    } catch {
      problem('Could not update the local print queue. Check the printer and the queue before printing again.')
    } finally {
      printing.current = false
      await reload()
    }
  }, [problem, reload, staffId, updateJob])

  useEffect(() => {
    if (!staffId) return
    void pruneCompletedSales(staffId, new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
      .catch(() => {}) // retain rather than risk deleting unsynced sales
      .then(reload)
    const tick = () => {
      void sync()
      void print()
      void reload()
    }
    const interval = setInterval(tick, TICK_MS)
    const wake = () => {
      void sync(true)
      void print()
    }
    const onVisible = () => { if (document.visibilityState === 'visible') wake() }
    wake()
    window.addEventListener('online', wake)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(interval)
      window.removeEventListener('online', wake)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [staffId, reload, sync, print])

  const prepare = useCallback(async (sale: PosLocalSale) => {
    if (!staffId || sale.staffId !== staffId || owner.current !== staffId) {
      throw new Error('Sign back in on this POS before taking money.')
    }
    await putDraft(sale)
    await reload()
  }, [reload, staffId])

  const confirm = useCallback(async (sale: PosLocalSale, recoveredAt?: string) => {
    if (!staffId || owner.current !== staffId) throw new Error('Cashier changed.')
    const recordedAt = recoveredAt === sale.startedAt ? recoveredAt : new Date().toISOString()
    const saved = await updateSale(sale.id, staffId, (current) => confirmCash(current, recordedAt))
    if (!saved || saved.status === 'awaiting_cash') throw new Error('The prepared sale could not be saved.')
    await reload()
    void sync(true)
    void print()
    return saved
  }, [print, reload, staffId, sync])

  const cancelDraft = useCallback(async (sale: PosLocalSale) => {
    if (!staffId || owner.current !== staffId) return
    await updateSale(sale.id, staffId, (current) => current.status === 'awaiting_cash' ? null : current)
    await reload()
  }, [reload, staffId])

  const retryReviewed = useCallback(async (sale: PosLocalSale) => {
    if (!staffId || owner.current !== staffId || !online) return
    await updateSale(sale.id, staffId, (current) => current.status === 'review' && current.request
      ? { ...current, status: 'pending', problem: undefined } : current)
    await reload()
    void sync(true)
  }, [online, reload, staffId, sync])

  const recoverPrint = useCallback(async (sale: PosLocalSale, job: PosPrintJob, action: 'printed' | 'reprint' | 'browser') => {
    const popup = action === 'browser' ? window.open('', '_blank') : null
    if (action === 'browser' && !popup) throw new Error('Allow pop-ups to print a local ticket.')
    if (popup) popup.opener = null
    try {
      if (action === 'printed') {
        await updateJob(sale.id, job.type, (current) => ({ ...current, state: 'sent' }))
      } else if (action === 'reprint') {
        const recoveryId = crypto.randomUUID()
        await updateJob(sale.id, job.type, (current) => current.state !== 'sending'
          ? { ...current, recoveryId, browser: false, state: 'ready' } : current)
        void print()
      } else if (popup) {
        const saved = await updateJob(sale.id, job.type, (current) => current.state !== 'sending'
          ? { ...current, state: 'uncertain', browser: true } : current)
        if (!saved?.jobs.find((item) => item.type === job.type && item.browser && item.state === 'uncertain')) {
          throw new Error('Another print attempt may still be in progress.')
        }
        fillBrowserPrint(popup, saved, job.type, job.state !== 'ready')
      }
    } catch (error) {
      popup?.close()
      throw error
    } finally {
      await reload()
    }
  }, [print, reload, updateJob])

  return {
    sales: state.owner === staffId ? state.sales : [],
    problem: state.owner === staffId ? state.problem : undefined,
    prepare, confirm, cancelDraft, sync, retryReviewed, recoverPrint,
  }
}
