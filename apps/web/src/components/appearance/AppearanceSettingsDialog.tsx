'use client'

import {
  cloneElement, useId, useRef,
  type ButtonHTMLAttributes, type MouseEvent, type ReactElement,
} from 'react'
import { Slot } from '@radix-ui/react-slot'
import { Settings2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { AppearanceControl } from './AppearanceControl'
import { useAppearance } from './AppearanceProvider'

type SettingsTriggerProps = Pick<ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-controls' | 'aria-haspopup' | 'className' | 'disabled'> & { 'data-personal-settings-trigger': '' }

export function AppearanceSettingsDialog({
  className,
  compact = false,
  trigger,
}: {
  className?: string
  compact?: boolean
  trigger?: ReactElement<SettingsTriggerProps>
}) {
  const { ready } = useAppearance()
  const dialog = useRef<HTMLDialogElement>(null)
  const openedFrom = useRef<HTMLButtonElement>(null)
  const dialogId = useId()
  const titleId = useId()
  const descriptionId = useId()
  const appearanceId = useId()

  function open(event: MouseEvent<HTMLButtonElement>) {
    if (!ready || event.defaultPrevented || !dialog.current || dialog.current.open) return
    event.preventDefault()
    openedFrom.current = event.currentTarget
    dialog.current.showModal()
  }

  function restoreFocus() {
    const original = openedFrom.current
    openedFrom.current = null
    const canFocus = (button: HTMLButtonElement) =>
      button.isConnected && !button.disabled && button.getClientRects().length > 0 &&
      window.getComputedStyle(button).visibility !== 'hidden'
    if (original && canFocus(original)) {
      original.focus({ preventScroll: true })
      if (document.activeElement === original) return
    }
    // A breakpoint change can hide the opener while Settings is on screen.
    for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-personal-settings-trigger]')) {
      if (canFocus(button)) {
        button.focus({ preventScroll: true })
        if (document.activeElement === button) return
      }
    }
  }

  const triggerProps: SettingsTriggerProps = {
    'data-personal-settings-trigger': '',
    'aria-controls': dialogId,
    'aria-haspopup': 'dialog',
    className: cn(trigger?.props.className, className),
    disabled: !ready || trigger?.props.disabled,
  }

  return (
    <>
      {trigger ? <Slot onClick={open}>{cloneElement(trigger, triggerProps)}</Slot> : (
        <Button
          {...triggerProps}
          type="button"
          variant="ghost"
          size={compact ? 'icon' : 'sm'}
          aria-label="Personal Settings"
          onClick={open}
          title={compact ? 'Personal Settings' : undefined}
          className={cn('min-h-11 shrink-0 text-muted-foreground', compact && 'size-11', className)}
        >
          <Settings2 aria-hidden />
          {!compact && 'Personal Settings'}
        </Button>
      )}
      {ready && createPortal(
        <dialog
          ref={dialog}
          id={dialogId}
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-border bg-card p-0 text-foreground shadow-2xl shadow-foreground/20 backdrop:bg-foreground/40 dark:shadow-black/40 dark:backdrop:bg-black/60"
          onClose={restoreFocus}
          onClick={(event) => {
            event.stopPropagation()
            if (event.target === event.currentTarget) event.currentTarget.close()
          }}
          onKeyDown={(event) => {
            // Let native Escape close only the top Settings dialog, not a
            // surrounding navigation drawer with its own Escape listener.
            if (event.key === 'Escape') event.stopPropagation()
          }}
        >
          <header className="flex items-start justify-between gap-3 border-b border-border p-5 sm:px-6">
            <div>
              <h2 id={titleId} className="text-lg font-bold">Personal Settings</h2>
              <p id={descriptionId} className="mt-1 text-sm text-muted-foreground">
                These settings apply only to this browser.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close Personal Settings"
              onClick={() => dialog.current?.close()}
            >
              <X aria-hidden />
            </Button>
          </header>
          <section aria-labelledby={appearanceId} className="space-y-3 p-5 sm:px-6">
            <div>
              <h3 id={appearanceId} className="font-semibold">Appearance</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Choose Light or Dark, or use System to follow your device.
              </p>
            </div>
            <AppearanceControl label="Color theme" />
          </section>
          <footer className="flex justify-end border-t border-border p-4 sm:px-6">
            <Button type="button" onClick={() => dialog.current?.close()}>Done</Button>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  )
}
