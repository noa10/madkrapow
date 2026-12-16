'use client'

import { useState } from 'react'
import { configureOfflinePrinter, localOfflinePrinterAddress } from '@/lib/pos/offline/print'
import type { PosLocalSale, PosPrintJob } from '@/lib/pos/offline/model'

interface Props {
  sales: PosLocalSale[]
  online: boolean
  problem?: string
  automaticPrinting: boolean
  onPrinterChange: (configured: boolean) => void
  confirm: (sale: PosLocalSale, recoveredAt?: string) => Promise<unknown>
  cancel: (sale: PosLocalSale) => Promise<unknown>
  retry: () => Promise<unknown>
  retryReviewed: (sale: PosLocalSale) => Promise<unknown>
  recoverPrint: (sale: PosLocalSale, job: PosPrintJob, action: 'printed' | 'reprint' | 'browser') => Promise<void>
}

const money = (cents: number) => `RM ${(cents / 100).toFixed(2)}`
const saleLabel = { awaiting_cash: 'Payment not confirmed', pending: 'Saved locally · awaiting sync', review: 'Needs reconciliation', synced: 'Synced' }
const jobLabel = { ready: 'Waiting', sending: 'Checking with bridge', sent: 'Sent / confirmed', uncertain: 'Check paper before retrying', failed: 'Print failed before sending' }

export function PosReconciliationPanel(props: Props) {
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [bridge, setBridge] = useState(localOfflinePrinterAddress)
  const [token, setToken] = useState('')
  const printer = (remove = false) => {
    setError(null)
    try {
      configureOfflinePrinter(remove ? null : { url: bridge, token })
      setToken('')
      props.onPrinterChange(!remove)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save this register’s print settings.')
    }
  }
  const pending = props.sales.filter((sale) => sale.status === 'pending').length
  const review = props.sales.filter((sale) => sale.status === 'review' || sale.status === 'awaiting_cash').length
  const active = props.sales.filter((sale) => sale.status !== 'synced' || sale.jobs.some((job) => job.state !== 'sent'))
  const synced = props.sales.filter((sale) => !active.includes(sale)).slice(-10).reverse()
  const interact = (run: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    void run().catch((failure: unknown) => setError(failure instanceof Error
      ? failure.message : 'Could not finish that action. Check the local queue before trying again.'))
      .finally(() => setBusy(false))
  }

  return (
    <section aria-label="POS connection and reconciliation" className="shrink-0 border-b border-border dark:border-white/10 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span role="status" className={props.online ? 'text-emerald-800 dark:text-emerald-400' : 'font-bold text-amber-800 dark:text-amber-300'}>
          {props.online ? 'Online' : 'Offline · new cash sales only'}
        </span>
        <span>{pending} pending {pending === 1 ? 'sale' : 'sales'}</span>
        {review > 0 && <span className="font-bold text-amber-800 dark:text-amber-300">{review} need review</span>}
        <button type="button" aria-expanded={expanded} aria-controls="pos-reconciliation"
          onClick={() => setExpanded((open) => !open)} className="underline underline-offset-2">
          Reconciliation &amp; print queue
        </button>
        {!props.automaticPrinting && <small>Automatic local printing unavailable; use ticket buttons.</small>}
      </div>
      {props.problem && <p className="mt-1 text-amber-800 dark:text-amber-300">{props.problem}</p>}
      {expanded && (
        <div id="pos-reconciliation" className="mt-2 max-h-64 space-y-2 overflow-auto rounded-md border border-border dark:border-white/15 p-2">
          <button type="button" disabled={!props.online || busy} onClick={() => interact(props.retry)} className="underline disabled:opacity-50">
            Retry pending sales
          </button>
          <details className="space-y-1">
            <summary>Local print bridge settings</summary>
            <p className="text-muted-foreground">Enter the private offline token supplied by the bridge administrator. It is saved only in this browser, not sent to the cloud.</p>
            <div className="flex flex-wrap gap-2">
              <label>Local address <input type="url" value={bridge} onChange={(event) => setBridge(event.target.value)}
                className="ml-1 rounded border border-input dark:border-white/20 bg-transparent px-2 py-1" /></label>
              <label>Offline print token <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)}
                className="ml-1 rounded border border-input dark:border-white/20 bg-transparent px-2 py-1" /></label>
              <button type="button" onClick={() => printer()} className="underline">Save print settings</button>
              {props.automaticPrinting && <button type="button" onClick={() => printer(true)} className="underline">Remove local settings</button>}
            </div>
          </details>
          {error && <p role="alert" className="text-destructive dark:text-red-300">{error}</p>}
          {!active.length && !synced.length && <p>No local transactions on this register.</p>}
          {[...active, ...synced].map((sale) => (
            <article key={sale.id} className="rounded border border-border dark:border-white/15 p-2">
              <p className="font-semibold">
                {sale.orderCode ?? sale.id.slice(0, 8)} · {money(sale.draft.expected_total_cents)} · {saleLabel[sale.status]}
              </p>
              <p className="text-muted-foreground">{sale.draft.payment_method === 'cash' ? 'Cash' : 'Company QR'} · {
                new Date(sale.request?.sold_at ?? sale.startedAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })
              }</p>
              {sale.draft.notes && (
                <p className="whitespace-pre-wrap break-words"><strong>Special instructions: </strong>{sale.draft.notes}</p>
              )}
              {sale.problem && <div className="text-amber-800 dark:text-amber-300">
                <p>{sale.problem} Do not ring up a replacement sale. Check with a manager.</p>
                <button type="button" className="underline" disabled={!props.online || busy}
                  onClick={() => interact(() => props.retryReviewed(sale))}>Retry this exact sale</button>
              </div>}
              {sale.status === 'awaiting_cash' && (
                <div className="flex flex-wrap gap-3">
                  <p className="basis-full">If payment was already taken, record it here. Do not collect it again.</p>
                  <button type="button" disabled={busy || (!props.online && sale.draft.payment_method !== 'cash')} className="underline"
                    onClick={() => {
                      const when = new Date(sale.startedAt).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })
                      if (window.confirm(`Record this recovered payment for the original sale time (${when}, Malaysia time)? Proceed only if payment was received then.`)) {
                        interact(() => props.confirm(sale, sale.startedAt))
                      }
                    }}>
                    Payment was received
                  </button>
                  <button type="button" disabled={busy} className="underline"
                    onClick={() => {
                      if (window.confirm('Discard this draft only if no payment was received. Continue?')) interact(() => props.cancel(sale))
                    }}>
                    No payment received · discard
                  </button>
                </div>
              )}
              {sale.jobs.map((job) => (
                <div key={job.type} className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span>{job.type === 'receipt' ? 'Receipt' : 'Kitchen docket'}: {jobLabel[job.state]}</span>
                  {(job.state === 'uncertain' || job.state === 'sending') && (
                    <button type="button" disabled={busy} className="underline"
                      onClick={() => interact(() => props.recoverPrint(sale, job, 'printed'))}>I checked: printed</button>
                  )}
                  {job.state !== 'sending' && (job.state !== 'ready' || !props.automaticPrinting) && (
                    <button type="button" disabled={busy} className="underline" onClick={() => {
                      if (job.state !== 'ready' && !window.confirm('Inspect the printer first. Continue only if a copy is still needed?')) return
                      const action = props.automaticPrinting && !job.browser ? 'reprint' : 'browser'
                      interact(() => props.recoverPrint(sale, job, action))
                    }}>{job.state === 'ready' ? 'Print ticket' : 'Print another copy'}</button>
                  )}
                  {props.automaticPrinting && (job.state === 'uncertain' || job.state === 'failed') && !job.browser && (
                    <button type="button" disabled={busy} className="underline" onClick={() => {
                      if (window.confirm('Check that the original did not print before using the browser. Continue?')) {
                        interact(() => props.recoverPrint(sale, job, 'browser'))
                      }
                    }}>Print in browser</button>
                  )}
                </div>
              ))}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
