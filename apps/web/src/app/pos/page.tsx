'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Loader2, Store } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { AppearanceToggle } from '@/components/appearance/AppearanceToggle'
import { AppearanceSettingsDialog } from '@/components/appearance/AppearanceSettingsDialog'
import { useToastStore } from '@/stores/toast'
import { MAX_ITEM_NOTES_LENGTH, MAX_MERGED_QUANTITY, MAX_MODIFIERS_PER_ITEM, MAX_ORDER_NOTES_LENGTH } from '@/lib/pos/table-orders'
import {
  posCartLineKey,
  posLineTotalCents,
  type PosCartModifier,
} from '@/lib/pos/cart'
import {
  buildTableSettleTarget,
  closeTableWarning,
  summarizeTable,
} from '@/lib/pos/tables'
import type {
  PosOpenOrder,
  PosSettleTarget,
  TableSummary,
} from '@/lib/pos/types'
import { cn } from '@/lib/utils'
import { PosMenu } from './components/PosMenu'
import { PosItemOptionsModal } from './components/PosItemOptionsModal'
import {
  PosSalePanel,
  type PosCartLine,
  type PosOrderType,
  type PosPaymentMethod,
} from './components/PosSalePanel'
import { PosPayNowModal } from './components/PosPayNowModal'
import { PosSettleModal } from './components/PosSettleModal'
import { PosTableBoard } from './components/PosTableBoard'
import { usePosData, type PosMenuItem, type PosModifierGroup } from './hooks/usePosData'
import { usePosSession, type PosLease } from './hooks/usePosSession'
import { usePosOutbox } from './hooks/usePosOutbox'
import { PosReconciliationPanel } from './components/PosReconciliationPanel'
import { primePosShell } from '@/lib/pos/offline/shell'
import { automaticLocalPrintingConfigured } from '@/lib/pos/offline/print'
import type { PosLocalSale } from '@/lib/pos/offline/model'

function formatPrice(cents: number): string {
  return `RM ${(cents / 100).toFixed(2)}`
}

/**
 * Authenticated POST helper for the POS.
 *
 * The web POS is same-origin and the staff session lives in Supabase's auth
 * cookies, so the route authenticates from the cookie jar exactly like the
 * admin API calls do. Do not gate the request on `auth.getSession()`: that
 * adds a Web-Lock-protected auth round-trip to every tap and can leave the
 * cashier staring at a button that never fires.
 */
async function posPost(path: string, body?: unknown) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = await res.json().catch(() => null)
  return { res, json }
}

type PosView = 'sale' | 'tables'

export default function PosPage() {
  const session = usePosSession()
  if (session.checking) {
    return <main className="grid min-h-screen place-items-center"><Loader2 aria-label="Checking staff access" className="h-10 w-10 animate-spin" /></main>
  }
  if (!session.lease) {
    return <main className="grid min-h-screen place-items-center p-4"><p>
      Staff access required. Reconnect and sign in on this register to make the POS available offline.
    </p></main>
  }
  return <PosRegister key={session.lease.id} lease={session.lease} online={session.networkReady} />
}

function PosRegister({ lease, online }: { lease: PosLease; online: boolean }) {
  const role = lease.role
  const addToast = useToastStore((state) => state.addToast)
  const outbox = usePosOutbox(lease.id, online)
  const [autoPrint, setAutoPrint] = useState(automaticLocalPrintingConfigured)
  const [shellReady, setShellReady] = useState(false)
  useEffect(() => {
    if (!online) return
    let mounted = true
    void primePosShell().then((ready) => { if (mounted) setShellReady(ready) })
    return () => { mounted = false }
  }, [online])
  const {
    categories,
    itemsByCategory,
    modifierGroupsByItem,
    itemsWithModifiers,
    noModifierItems,
    loadModifierGroupsForItem,
    tables,
    openOrders,
    loading,
    menuReady,
    error,
    refresh,
  } = usePosData(lease.id, online)

  const [view, setView] = useState<PosView>('sale')
  const [orderType, setOrderType] = useState<PosOrderType>(online ? 'dine_in' : 'take_away')
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null)
  const [pax, setPax] = useState(2)
  const [customerName, setCustomerName] = useState('')
  const [orderNotes, setOrderNotes] = useState('')
  const [includeCutlery, setIncludeCutlery] = useState(false)
  const [cart, setCart] = useState<PosCartLine[]>([])
  const [optionsItem, setOptionsItem] = useState<{
    item: PosMenuItem
    groups: PosModifierGroup[]
  } | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<PosPaymentMethod>('cash')
  const [payNowOpen, setPayNowOpen] = useState(false)
  const [reservation, setReservation] = useState<{ sale: PosLocalSale; revision: number } | null>(null)
  const prepared = reservation?.sale
  // Reopening Reconciliation must not clear another sale, even an identical
  // one. Only changes to the editable order advance its in-memory revision.
  const saleRevision = useRef(0)
  useLayoutEffect(() => {
    saleRevision.current += 1
  }, [cart, orderType, selectedTableId, pax, customerName, orderNotes, includeCutlery, paymentMethod])
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [lastOrderNumber, setLastOrderNumber] = useState<string | null>(null)
  const [settleTarget, setSettleTarget] = useState<PosSettleTarget | null>(null)
  const [settleError, setSettleError] = useState<string | null>(null)
  const [voidOrder, setVoidOrder] = useState<PosOpenOrder | null>(null)
  const [newOrderTarget, setNewOrderTarget] = useState<TableSummary | null>(null)
  const [closeTableTarget, setCloseTableTarget] = useState<TableSummary | null>(null)
  const hasDraft = cart.length > 0 || orderNotes.length > 0
  const closingDraft = hasDraft && orderType === 'dine_in' && closeTableTarget?.table.id === selectedTableId
  const [reopenTableTarget, setReopenTableTarget] = useState<TableSummary | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const submitLock = useRef(false)

  const summaries = useMemo<TableSummary[]>(
    () =>
      tables.map((table) =>
        summarizeTable(
          table,
          openOrders.filter((order) => order.table_id === table.id)
        )
      ),
    [tables, openOrders]
  )

  const summariesByTableId = useMemo(
    () => new Map(summaries.map((summary) => [summary.table.id, summary])),
    [summaries]
  )

  /** Grouped unpaid total at the selected table (one collect action). */
  const pendingTargetAtTable = useMemo(() => {
    if (!selectedTableId) return null
    const summary = summariesByTableId.get(selectedTableId)
    return summary ? buildTableSettleTarget(summary) : null
  }, [selectedTableId, summariesByTableId])

  const totalCents = useMemo(
    () =>
      cart.reduce(
        (sum, line) =>
          sum + posLineTotalCents(line.item.price_cents, line.modifiers, line.quantity),
        0
      ),
    [cart]
  )

  // One count per bill: a table with two unpaid rounds is still one collect.
  const unpaidCount = useMemo(() => {
    const unpaidTables = summaries.filter((summary) => summary.hasUnpaid).length
    const unpaidTakeawayOrders = openOrders.filter(
      (order) => order.status === 'pending' && order.delivery_type === 'self_pickup'
    ).length
    return unpaidTables + unpaidTakeawayOrders
  }, [summaries, openOrders])

  const unpaidTakeaway = useMemo(
    () =>
      openOrders.filter(
        (order) =>
          order.status === 'pending' && order.delivery_type === 'self_pickup'
      ),
    [openOrders]
  )

  const selectedTable = tables.find((table) => table.id === selectedTableId)
  const qrLabel =
    orderType === 'dine_in'
      ? `${selectedTable?.label ? `Table ${selectedTable.label}` : 'Dine-in'} · ${pax} pax`
      : `Take-away · ${customerName.trim() || 'Walk-in'}`

  const addToCart = useCallback(
    (
      item: PosMenuItem,
      modifiers: PosCartModifier[] = [],
      notes = '',
      quantity = 1
    ) => {
      const key = posCartLineKey(
        item.id,
        modifiers.map((modifier) => modifier.id),
        notes
      )
      setCart((previous) => {
        const existing = previous.find((line) => line.key === key)
        if (existing) {
          return previous.map((line) =>
            line.key === key
              ? {
                  ...line,
                  quantity: Math.min(
                    MAX_MERGED_QUANTITY,
                    line.quantity + quantity
                  ),
                }
              : line
          )
        }
        return [
          ...previous,
          {
            key,
            item,
            quantity: Math.min(MAX_MERGED_QUANTITY, quantity),
            modifiers,
            notes,
          },
        ]
      })
    },
    []
  )

  const handleMenuSelect = useCallback(
    async (item: PosMenuItem) => {
      const cached = modifierGroupsByItem.get(item.id)
      if (cached && cached.length > 0) {
        setOptionsItem({ item, groups: cached })
        return
      }

      if (noModifierItems.has(item.id)) {
        addToCart(item)
        return
      }

      if (!online) {
        addToast({
          type: 'error', title: 'Options are not available offline',
          description: 'Reconnect and refresh the menu before selling this item.',
        })
        return
      }

      // Prefetch empty/stale or groups missing: check the DB before adding, so
      // a customizable dish can never be added without its options.
      const groups = await loadModifierGroupsForItem(item.id)
      if (groups === null) {
        addToast({
          type: 'error',
          title: 'Could not load options',
          description: 'Please retry. The dish was not added to the sale.',
        })
        return
      }
      if (groups.length > 0) {
        setOptionsItem({ item, groups })
        return
      }

      addToCart(item)
    },
    [
      modifierGroupsByItem,
      noModifierItems,
      loadModifierGroupsForItem,
      addToCart,
      addToast,
      online,
    ]
  )

  const changeQuantity = useCallback((lineKey: string, delta: number) => {
    setCart((previous) =>
      previous
        .map((line) =>
          line.key === lineKey
            ? {
                ...line,
                quantity: Math.min(
                  MAX_MERGED_QUANTITY,
                  Math.max(0, line.quantity + delta)
                ),
              }
            : line
        )
        .filter((line) => line.quantity > 0)
    )
  }, [])

  const removeLine = useCallback((lineKey: string) => {
    setCart((previous) => previous.filter((line) => line.key !== lineKey))
  }, [])

  const resetSale = useCallback(() => {
    setCart([])
    setCustomerName('')
    setOrderNotes('')
    setPaymentMethod('cash')
    setIncludeCutlery(false)
    setPayNowOpen(false)
    setReservation(null)
    setSubmitError(null)
  }, [])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await refresh()
    } finally {
      setRefreshing(false)
    }
  }, [refresh])

  const handleSubmit = async () => {
    if (submitLock.current || cart.length === 0 || !menuReady) return
    if (!online && paymentMethod !== 'cash') {
      addToast({ type: 'error', title: 'Company QR requires internet access' })
      return
    }
    if (orderType === 'dine_in' && !selectedTableId) {
      addToast({ type: 'error', title: 'Choose a table, or use take-away for this cash sale' })
      return
    }
    if (orderType === 'take_away' && !customerName.trim()) {
      addToast({ type: 'error', title: 'Enter the customer name for take-away' })
      return
    }
    if (cart.length > 50 || customerName.trim().length > 120 || orderNotes.trim().length > MAX_ORDER_NOTES_LENGTH ||
        cart.some((line) => line.modifiers.length > MAX_MODIFIERS_PER_ITEM || line.notes.trim().length > MAX_ITEM_NOTES_LENGTH) ||
        !Number.isSafeInteger(totalCents) || totalCents < 0 || totalCents > 2_147_483_647) {
      addToast({
        type: 'error', title: 'This sale needs a correction before taking payment',
        description: 'Check the line count, add-ons, customer name, notes and total.',
      })
      return
    }
    if (outbox.sales.some((sale) => sale.status === 'awaiting_cash')) {
      addToast({
        type: 'error', title: 'Review the unfinished sale first',
        description: 'Open Reconciliation & print queue to record or discard the earlier payment.',
      })
      return
    }
    submitLock.current = true
    setSubmitting(true)
    setSubmitError(null)
    try {
      const revision = saleRevision.current
      const id = crypto.randomUUID()
      const sale: PosLocalSale = {
        id, staffId: lease.id, startedAt: new Date().toISOString(), status: 'awaiting_cash', jobs: [],
        tableLabel: orderType === 'dine_in' ? selectedTable?.label : undefined,
        draft: {
          idempotency_key: id,
          expected_total_cents: totalCents,
          items: cart.map((line) => ({
            menu_item_id: line.item.id,
            quantity: line.quantity,
            modifier_ids: line.modifiers.map((modifier) => modifier.id),
            notes: line.notes || undefined,
          })),
          payment_method: paymentMethod,
          order_type: orderType,
          table_id: orderType === 'dine_in' ? selectedTableId ?? undefined : undefined,
          pax: orderType === 'dine_in' ? pax : undefined,
          customer_name: customerName.trim() || undefined,
          ...(orderNotes.trim() ? { notes: orderNotes.trim() } : {}),
          include_cutlery: includeCutlery,
        },
        lines: cart.map((line) => ({
          name: line.item.name,
          quantity: line.quantity,
          unit_price_cents: posLineTotalCents(line.item.price_cents, line.modifiers, 1),
          modifiers: line.modifiers.map((modifier) => modifier.name),
          item_note: line.notes || undefined,
        })),
      }
      await outbox.prepare(sale)
      setReservation({ sale, revision })
      setPayNowOpen(true)
    } catch {
      addToast({
        type: 'error', title: 'Could not prepare the sale on this device',
        description: 'No payment was recorded. Do not collect until local storage is available.',
      })
    } finally {
      setSubmitting(false)
      submitLock.current = false
    }
  }

  const confirmPayment = async (sale: PosLocalSale, recoveredAt?: string) => {
    if (submitLock.current) return
    submitLock.current = true
    setSubmitting(true)
    setSubmitError(null)
    try {
      const saved = await outbox.confirm(sale, recoveredAt)
      setLastOrderNumber(saved.orderCode ?? saved.id.slice(0, 8))
      addToast({
        type: 'success',
        title: saved.status === 'synced' ? 'Sale synced' : 'Payment saved on this device',
        description: `${formatPrice(sale.draft.expected_total_cents)} · Reconciliation shows sync and print status.`,
      })
      if (reservation?.sale.id === saved.id) {
        if (reservation.revision === saleRevision.current) {
          resetSale()
        } else {
          setReservation(null)
          setPayNowOpen(false)
        }
      }
    } finally {
      setSubmitting(false)
      submitLock.current = false
    }
  }

  const handlePayNowConfirm = async () => {
    if (!prepared) return
    try {
      await confirmPayment(prepared)
    } catch {
      setSubmitError('This device could not confirm the saved payment. Do not collect again. Check Reconciliation before taking another sale.')
    }
  }

  const handleSettle = async (method: 'cash' | 'qr_pay') => {
    if (!online || !settleTarget || busyId) return
    setBusyId(settleTarget.id)
    setSettleError(null)
    const path =
      settleTarget.kind === 'table'
        ? `/api/pos/tables/${settleTarget.id}/settle`
        : `/api/pos/orders/${settleTarget.id}/settle`
    const body =
      settleTarget.kind === 'table'
        ? { payment_method: method, order_ids: settleTarget.orderIds }
        : { payment_method: method }
    try {
      const { res, json } = await posPost(path, body)
      // A retry whose first response was lost: the RPC found nothing left to
      // charge and reports success. Nothing was charged twice.
      if (json?.already_settled) {
        setSettleTarget(null)
        setSettleError(null)
        addToast({
          type: 'info',
          title: 'Already collected',
          description: 'This bill was paid from another screen. Nothing was charged twice.',
        })
        await refresh()
        return
      }
      if (!res.ok) {
        const code = json?.code as string | undefined
        // A table edited during the confirm window is a safe rejection: close,
        // refresh and let the cashier review the new total.
        if (code === 'stale_settle') {
          setSettleTarget(null)
          setSettleError(null)
          addToast({
            type: 'error',
            title: 'Table changed',
            description:
              'A round was added or paid while you were collecting. Review the new total and try again.',
          })
          await refresh()
          return
        }
        // Lost response after the server committed: the money is already in.
        if (code === 'already_paid') {
          setSettleTarget(null)
          setSettleError(null)
          addToast({
            type: 'info',
            title: 'Already collected',
            description: 'This bill was paid from another screen. Nothing was charged twice.',
          })
          await refresh()
          return
        }
        const message = json?.error ?? `HTTP ${res.status}`
        setSettleError(message)
        addToast({
          type: 'error',
          title: 'Could not collect payment',
          description: message,
        })
        return
      }
      const amount = json.amount_cents ?? settleTarget.amountCents
      addToast({
        type: 'success',
        title: 'Payment collected',
        description:
          settleTarget.kind === 'table'
            ? `${settleTarget.label} · ${json.settled_count ?? settleTarget.orderCount} order${
                (json.settled_count ?? settleTarget.orderCount) === 1 ? '' : 's'
              } · ${formatPrice(amount)}`
            : `${settleTarget.label} · ${formatPrice(amount)}`,
      })
      setSettleTarget(null)
      setSettleError(null)
      await refresh()
    } catch {
      setSettleError('Network error — check the connection and try again.')
      addToast({ type: 'error', title: 'Network error' })
    } finally {
      setBusyId(null)
    }
  }

  const handleVoid = async () => {
    if (!online || !voidOrder || busyId) return
    const order = voidOrder
    setBusyId(order.id)
    try {
      const { res, json } = await posPost(
        `/api/admin/orders/${order.id}/status`,
        { status: 'cancelled' }
      )
      if (!res.ok) {
        addToast({
          type: 'error',
          title: 'Could not void the order',
          description: json?.error ?? `HTTP ${res.status}`,
        })
        return
      }
      addToast({
        type: 'success',
        title: `Order ${order.display_code ?? ''} voided`,
        description: 'The unpaid ticket was removed from the kitchen queue.',
      })
      setVoidOrder(null)
      await refresh()
    } catch {
      addToast({ type: 'error', title: 'Network error' })
    } finally {
      setBusyId(null)
    }
  }

  const handleCloseTable = async () => {
    if (!online || !closeTableTarget || busyId) return
    const { table, orders } = closeTableTarget
    setBusyId(table.id)
    try {
      // Send the exact tickets the dialog listed. The RPC refuses the close if
      // the table gained or lost a round in the meantime.
      const { res, json } = await posPost(`/api/pos/tables/${table.id}/close`, {
        order_ids: orders.map((order) => order.id),
      })
      if (!res.ok) {
        if (json?.code === 'stale_close') {
          setCloseTableTarget(null)
          addToast({
            type: 'error',
            title: 'Table changed',
            description:
              'A round was added or paid while you were closing. Review the table and try again.',
          })
          await refresh()
          return
        }
        addToast({
          type: 'error',
          title: 'Could not close the table',
          description: json?.error ?? `HTTP ${res.status}`,
        })
        return
      }
      addToast({
        type: 'success',
        title: `Table ${table.label} closed`,
        description: `${json.closed} order${json.closed === 1 ? '' : 's'} marked served.`,
      })
      setCloseTableTarget(null)
      if (selectedTableId === table.id) {
        setSelectedTableId(null)
        if (closingDraft) resetSale()
        if (orderType === 'dine_in') setPax(2)
      }
      await refresh()
    } catch {
      addToast({ type: 'error', title: 'Network error' })
    } finally {
      setBusyId(null)
    }
  }

  const handleReopenTable = async (note?: string) => {
    if (!online || !reopenTableTarget || busyId) return
    const { table } = reopenTableTarget
    const reason = (note ?? '').trim()
    if (!reason) return
    setBusyId(table.id)
    try {
      const { res, json } = await posPost(`/api/pos/tables/${table.id}/reopen`, {
        reason,
      })
      if (!res.ok) {
        addToast({
          type: 'error',
          title: 'Could not reopen the table',
          description: json?.error ?? `HTTP ${res.status}`,
        })
        return
      }
      addToast({
        type: 'success',
        title: `Table ${table.label} reopened`,
        description: `${json.reopened} order${json.reopened === 1 ? '' : 's'} restored to the kitchen.`,
      })
      setReopenTableTarget(null)
      await refresh()
    } catch {
      addToast({ type: 'error', title: 'Network error' })
    } finally {
      setBusyId(null)
    }
  }

  const startTableOrder = (summary: TableSummary) => {
    setNewOrderTarget(null)
    setOrderType('dine_in')
    setSelectedTableId(summary.table.id)
    setPax(summary.pax ?? 2)
    resetSale()
    setView('sale')
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
      </div>
    )
  }

  return (
    <div className="flex h-dvh flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 dark:border-white/10 dark:bg-transparent">
        <div className="flex items-center gap-2">
          <Store className="h-5 w-5 text-primary" />
          <h1 className="text-base font-bold text-foreground">Counter POS</h1>
          {lastOrderNumber && (
            <span className="hidden text-xs text-muted-foreground sm:inline">
              Last: {lastOrderNumber}
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border dark:border-white/10 bg-muted/45 dark:bg-white/5 p-0.5">
            <button
              type="button"
              onClick={() => setView('sale')}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-bold transition',
                view === 'sale'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Sale
            </button>
            <button
              type="button"
              disabled={!online}
              onClick={() => setView('tables')}
              className={cn(
                'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-bold transition',
                view === 'tables'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              Tables
              {unpaidCount > 0 && (
                <Badge className="border-none bg-amber-500 px-1.5 text-[10px] text-black">
                  {unpaidCount}
                </Badge>
              )}
            </button>
          </div>
          <AppearanceToggle />
          <AppearanceSettingsDialog compact />
          <Button asChild variant="ghost" size="sm">
            <Link href="/admin">
              <ArrowLeft className="h-3.5 w-3.5" />
              Admin
            </Link>
          </Button>
        </div>
      </header>

      <PosReconciliationPanel
        sales={outbox.sales}
        online={online}
        problem={outbox.problem}
        automaticPrinting={autoPrint}
        onPrinterChange={setAutoPrint}
        confirm={confirmPayment}
        cancel={outbox.cancelDraft}
        retry={() => outbox.sync(true)}
        retryReviewed={outbox.retryReviewed}
        recoverPrint={outbox.recoverPrint}
      />
      {online && !shellReady && (
        <p className="shrink-0 px-3 text-xs text-amber-800 dark:text-amber-300">
          Offline restart protection not confirmed. Use a normal browser profile and open this page online first.
        </p>
      )}
      {error && (
        <p className="border-b border-red-900/20 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3 py-2 text-xs text-destructive dark:text-red-400">
          {error}
        </p>
      )}

      {view === 'sale' || !online ? (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <PosMenu
            categories={categories}
            itemsByCategory={itemsByCategory}
            itemsWithModifiers={itemsWithModifiers}
            onSelect={handleMenuSelect}
          />
          <PosSalePanel
            orderType={orderType}
            onOrderTypeChange={setOrderType}
            tables={tables}
            summaries={summariesByTableId}
            selectedTableId={selectedTableId}
            onSelectTable={setSelectedTableId}
            pax={pax}
            onPaxChange={setPax}
            customerName={customerName}
            onCustomerNameChange={setCustomerName}
            orderNotes={orderNotes}
            onOrderNotesChange={setOrderNotes}
            includeCutlery={includeCutlery}
            onIncludeCutleryChange={setIncludeCutlery}
            pendingTarget={pendingTargetAtTable}
            onCollectUnpaid={(target) => {
              setSettleError(null)
              setSettleTarget(target)
            }}
            cart={cart}
            onChangeQuantity={changeQuantity}
            onRemove={removeLine}
            onClear={resetSale}
            paymentMethod={paymentMethod}
            onPaymentMethodChange={setPaymentMethod}
            cashOnly={!online}
            totalCents={totalCents}
            submitting={submitting || !menuReady}
            onSubmit={() => { void handleSubmit() }}
          />
        </div>
      ) : (
        <PosTableBoard
          summaries={summaries}
          unpaidTakeaway={unpaidTakeaway}
          role={role}
          busyId={busyId}
          refreshing={refreshing}
          onNewOrder={(_, summary) => {
            if (hasDraft) setNewOrderTarget(summary)
            else startTableOrder(summary)
          }}
          onSettle={(target) => {
            setSettleError(null)
            setSettleTarget(target)
          }}
          onVoid={setVoidOrder}
          onCloseTable={setCloseTableTarget}
          onReopenTable={setReopenTableTarget}
          onRefresh={handleRefresh}
        />
      )}

      <PosPayNowModal
        open={payNowOpen}
        method={prepared?.draft.payment_method ?? paymentMethod}
        amountCents={prepared?.draft.expected_total_cents ?? totalCents}
        label={qrLabel}
        orderNotes={prepared?.draft.notes}
        busy={submitting}
        error={submitError}
        onClose={() => {
          if (!submitting) {
            setPayNowOpen(false)
            setSubmitError(null)
          }
        }}
        onConfirm={() => { void handlePayNowConfirm() }}
      />

      {optionsItem && (
        <PosItemOptionsModal
          key={optionsItem.item.id}
          item={optionsItem.item}
          groups={optionsItem.groups}
          onClose={() => setOptionsItem(null)}
          onAdd={({ quantity, modifiers, notes }) => {
            addToCart(optionsItem.item, modifiers, notes, quantity)
            setOptionsItem(null)
          }}
        />
      )}

      <PosSettleModal
        key={
          settleTarget
            ? `${settleTarget.kind}:${settleTarget.id}`
            : 'no-settle-target'
        }
        target={settleTarget}
        busy={busyId !== null}
        error={settleError}
        onClose={() => {
          if (!busyId) {
            setSettleTarget(null)
            setSettleError(null)
          }
        }}
        onConfirm={handleSettle}
      />

      <ConfirmModal
        open={voidOrder !== null}
        onClose={() => {
          if (!busyId) setVoidOrder(null)
        }}
        title={`Void order ${voidOrder?.display_code ?? ''}?`}
        description="This cancels the unpaid order and removes it from the kitchen queue. Use it when a customer left or the order was keyed incorrectly."
        confirmLabel="Void order"
        variant="danger"
        loading={busyId !== null && busyId === voidOrder?.id}
        onConfirm={handleVoid}
      />

      <ConfirmModal
        open={newOrderTarget !== null}
        onClose={() => setNewOrderTarget(null)}
        title={`Start a new order for table ${newOrderTarget?.table.label ?? ''}?`}
        description="This will discard the current sale’s unsent dishes and special instructions."
        confirmLabel="Discard and start"
        variant="warning"
        onConfirm={() => { if (newOrderTarget) startTableOrder(newOrderTarget) }}
      />

      <ConfirmModal
        open={closeTableTarget !== null}
        onClose={() => {
          if (!busyId) setCloseTableTarget(null)
        }}
        title={`Close table ${closeTableTarget?.table.label ?? ''}?`}
        description={[
          closeTableWarning(closeTableTarget?.kitchenActiveOrderCount ?? 0) ??
            'Closing marks every order served and frees the table for the next guests.',
          closingDraft && 'This will also discard the unsent dishes and special instructions for this table.',
        ].filter(Boolean).join(' ')}
        confirmLabel="Close table"
        variant="warning"
        loading={busyId !== null && busyId === closeTableTarget?.table.id}
        onConfirm={handleCloseTable}
      />

      <ConfirmModal
        open={reopenTableTarget !== null}
        onClose={() => {
          if (!busyId) setReopenTableTarget(null)
        }}
        title={`Reopen table ${reopenTableTarget?.table.label ?? ''}?`}
        description="Today's closed orders are restored to the kitchen as Ready and the table re-occupies. Only use this when the table was closed by mistake."
        confirmLabel="Reopen table"
        variant="warning"
        loading={busyId !== null && busyId === reopenTableTarget?.table.id}
        requireNote
        noteMinLength={3}
        notePlaceholder="Why is this table being reopened? (min 3 chars)"
        onConfirm={handleReopenTable}
      />
    </div>
  )
}
