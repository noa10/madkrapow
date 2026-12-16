'use client'

import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function shouldDismissSale(distance: number, elapsed: number) {
  return distance >= 96 || (distance >= 36 && distance >= elapsed * 0.65)
}

function bindSwipe(sheet: HTMLDialogElement) {
  let start: { x: number; y: number; time: number; threshold: number } | null = null
  let dragging = false

  function reset() {
    start = null
    dragging = false
    sheet.style.transform = ''
  }

  function begin(event: TouchEvent) {
    reset()
    if (event.touches.length !== 1) return
    // Let a cashier scroll through a long instruction without dismissing the sale.
    if (event.target instanceof HTMLTextAreaElement) return
    for (let element = event.target as Element | null; element && element !== sheet; element = element.parentElement) {
      if (element.tagName === 'FOOTER') break
      if (element.scrollTop > 0) return
    }
    const touch = event.touches[0]
    const control = event.target instanceof Element && event.target.closest('button, input, label')
    start = {
      x: touch.clientX,
      y: touch.clientY,
      time: event.timeStamp,
      threshold: control ? 12 : 6,
    }
  }

  function move(event: TouchEvent) {
    if (!start) return
    if (!event.cancelable || event.touches.length !== 1) return reset()
    const touch = event.touches[0]
    const distance = touch.clientY - start.y
    const sideways = Math.abs(touch.clientX - start.x)
    if (!dragging) {
      if (Math.max(Math.abs(distance), sideways) < start.threshold) return
      if (distance <= sideways) return reset()
      dragging = true
    }
    event.preventDefault()
    sheet.style.transform = `translateY(${Math.max(0, distance)}px)`
  }

  function end(event: TouchEvent) {
    if (start && dragging) {
      if (event.cancelable) event.preventDefault()
      const distance = event.changedTouches[0].clientY - start.y
      if (shouldDismissSale(distance, event.timeStamp - start.time)) sheet.close()
    }
    reset()
  }

  sheet.addEventListener('touchstart', begin, { passive: true })
  sheet.addEventListener('touchmove', move, { passive: false })
  sheet.addEventListener('touchend', end)
  sheet.addEventListener('touchcancel', reset)
  return () => {
    sheet.removeEventListener('touchstart', begin)
    sheet.removeEventListener('touchmove', move)
    sheet.removeEventListener('touchend', end)
    sheet.removeEventListener('touchcancel', reset)
  }
}

interface SaleSheetProps {
  dialogRef: RefObject<HTMLDialogElement | null>
  total: string
  children: ReactNode
}

export function SaleSheet({ dialogRef, total, children }: SaleSheetProps) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const sheet = dialogRef.current
    if (!sheet || !open) return
    sheet.showModal()
    const desktop = window.matchMedia('(min-width: 64rem)')
    const closeOnDesktop = () => {
      if (desktop.matches) sheet.close()
    }
    desktop.addEventListener('change', closeOnDesktop)
    closeOnDesktop()
    const unbind = bindSwipe(sheet)
    return () => {
      desktop.removeEventListener('change', closeOnDesktop)
      unbind()
    }
  }, [dialogRef, open])

  return (
    <>
      <div className="shrink-0 border-t border-border dark:border-white/10 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:hidden">
        <Button aria-haspopup="dialog" className="min-h-11 w-full justify-between" onClick={() => setOpen(true)}>
          Review sale <span>{total}</span>
        </Button>
      </div>
      {open ? (
        <dialog
          ref={dialogRef}
          aria-label="Review sale"
          className="fixed inset-x-0 bottom-0 top-auto m-0 max-h-[92dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-card p-0 text-foreground dark:bg-background backdrop:bg-black/60 open:flex open:flex-col"
          onClose={() => setOpen(false)}
        >
          <header className="relative flex shrink-0 items-center justify-between border-b border-border dark:border-white/10 px-3 pt-3">
            <span aria-hidden className="absolute left-1/2 top-2 h-1.5 w-12 -translate-x-1/2 rounded-full bg-muted-foreground" />
            <h2 className="font-bold">Review sale</h2>
            <button type="button" aria-label="Close sale review" className="grid size-11 place-items-center" onClick={() => dialogRef.current?.close()}>
              <X className="size-5" />
            </button>
          </header>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] [&>*]:shrink-0">
            {children}
          </div>
        </dialog>
      ) : (
        <aside className="hidden w-96 shrink-0 flex-col gap-3 overflow-y-auto border-l border-border dark:border-white/10 bg-card p-3 lg:flex dark:bg-transparent">
          {children}
        </aside>
      )}
    </>
  )
}
