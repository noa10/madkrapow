'use client'

import { X, CheckCircle, AlertCircle, AlertTriangle, Info, Tag } from 'lucide-react'
import { useToastStore, type ToastType } from '@/stores/toast'
import { cn } from '@/lib/utils'

const toastStyles: Record<ToastType, string> = {
  success: 'border-feedback-success-border bg-feedback-success-soft text-feedback-success dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-400',
  error: 'border-feedback-danger-border bg-feedback-danger-soft text-feedback-danger dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400',
  warning: 'border-feedback-warning-border bg-feedback-warning-soft text-feedback-warning dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400',
  info: 'border-feedback-info-border bg-feedback-info-soft text-feedback-info dark:border-primary/30 dark:bg-primary/10 dark:text-primary',
  promo: 'border-feedback-warning-border bg-feedback-warning-soft text-feedback-warning dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-400',
}

const toastIcons: Record<ToastType, React.ReactNode> = {
  success: <CheckCircle aria-hidden className="h-4 w-4" />,
  error: <AlertCircle aria-hidden className="h-4 w-4" />,
  warning: <AlertTriangle aria-hidden className="h-4 w-4" />,
  info: <Info aria-hidden className="h-4 w-4" />,
  promo: <Tag aria-hidden className="h-4 w-4" />,
}

interface ToastItemProps {
  id: string
  type: ToastType
  title: string
  description?: string
  action?: { label: string; onClick: () => void }
}

export function ToastItem({ id, type, title, description, action }: ToastItemProps) {
  const removeToast = useToastStore((state) => state.removeToast)

  // Dismissal is owned by the store's timer. Do not remove the toast in an
  // unmount cleanup: React StrictMode mounts, cleans up and re-mounts every
  // component in development, so that cleanup removed each toast the instant
  // it appeared and made every success/error message invisible in dev.
  return (
    <div
      className={cn(
        'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border p-4 shadow-lg shadow-foreground/10 backdrop-blur-sm dark:shadow-black/20 animate-fade-in-up',
        toastStyles[type]
      )}
      role="alert"
    >
      <div className="mt-0.5 shrink-0">{toastIcons[type]}</div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground">{title}</p>
        {description && (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        )}
        {action && (
          <button
            type="button"
            onClick={() => {
              action.onClick()
              removeToast(id)
            }}
            className="mt-2 rounded-sm text-xs font-medium underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => removeToast(id)}
        className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="Dismiss notification"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
