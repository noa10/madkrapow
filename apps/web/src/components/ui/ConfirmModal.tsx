"use client"

import { useState, useEffect, useId, useRef, useCallback, type FormEvent } from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"
import { InlineSpinner } from "./InlineSpinner"

interface ConfirmModalProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: "danger" | "warning" | "default"
  loading?: boolean
  requireNote?: boolean
  noteMinLength?: number
  notePlaceholder?: string
  onConfirm: (note?: string) => void
}

export function ConfirmModal({
  open,
  onClose,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "default",
  loading = false,
  requireNote = false,
  noteMinLength = 0,
  notePlaceholder = "Enter a reason...",
  onConfirm,
}: ConfirmModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const noteId = useId()
  const noteErrorId = useId()
  const [note, setNote] = useState("")
  const noteValid = !requireNote || note.length >= noteMinLength
  const noteInvalid = note.length > 0 && !noteValid

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      dialog.showModal()
    } else {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [open, onClose])

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault()
      if (!noteValid || loading) return
      onConfirm(requireNote ? note : undefined)
    },
    [noteValid, loading, onConfirm, requireNote, note]
  )

  const confirmBtnClass = cn(
    "rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200 flex items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    variant === "danger" &&
      "border border-feedback-danger-border bg-feedback-danger-soft text-feedback-danger hover:bg-feedback-danger-hover dark:border-red-500/30 dark:bg-red-500/15 dark:text-red-400 dark:hover:bg-red-500/25",
    variant === "warning" &&
      "border border-feedback-warning-border bg-feedback-warning-soft text-feedback-warning hover:bg-feedback-warning-hover dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-400 dark:hover:bg-amber-500/25",
    variant === "default" &&
      "border border-primary/30 bg-primary/10 text-primary hover:bg-primary/15 dark:border-gold/30 dark:bg-gold/15 dark:text-gold dark:hover:bg-gold/25",
    (loading || !noteValid) && "opacity-50 cursor-not-allowed"
  )

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      className={cn(
        "backdrop:bg-foreground/40 backdrop:backdrop-blur-sm dark:backdrop:bg-black/60",
        "bg-transparent border-none p-0 m-auto",
        "max-w-md w-[calc(100%-2rem)]",
        "open:animate-fade-in-up"
      )}
    >
      <form
        onSubmit={handleSubmit}
        aria-busy={loading || undefined}
        className="rounded-xl border border-border bg-card p-6 shadow-2xl shadow-foreground/15 dark:border-white/10 dark:shadow-black/40"
      >
        {/* Header */}
        <div className="flex items-start justify-between mb-4">
          <h2 id={titleId} className="text-base font-semibold text-foreground">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="rounded-lg p-1.5 text-muted-foreground transition-all hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/5"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Description */}
        {description && (
          <p id={descriptionId} className="text-sm text-muted-foreground mb-4">{description}</p>
        )}

        {/* Note textarea */}
        {requireNote && (
          <div className="mb-4">
            <label htmlFor={noteId} className="sr-only">Note</label>
            <textarea
              id={noteId}
              ref={noteRef}
              aria-describedby={noteInvalid ? noteErrorId : undefined}
              aria-invalid={noteInvalid || undefined}
              aria-required={noteMinLength > 0 || undefined}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={notePlaceholder}
              rows={3}
              className={cn(
                "w-full rounded-lg border bg-surface-sunk px-3 py-2 text-sm text-foreground dark:bg-white/5",
                "placeholder:text-muted-foreground dark:placeholder:text-muted-foreground/50",
                "focus:outline-none focus:ring-1 focus:ring-ring focus:border-ring dark:focus:ring-gold/40 dark:focus:border-gold/30",
                "transition-all resize-none",
                noteInvalid
                  ? "border-feedback-danger light:focus:border-feedback-danger light:focus:ring-feedback-danger dark:border-red-500/40"
                  : "border-input dark:border-white/10"
              )}
              disabled={loading}
            />
            {noteInvalid && (
              <p id={noteErrorId} className="mt-1 text-[11px] text-feedback-danger dark:text-red-400">
                {noteMinLength - note.length} more character{noteMinLength - note.length !== 1 ? "s" : ""} required
              </p>
            )}
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="rounded-lg px-4 py-2 text-sm font-medium text-muted-foreground transition-all hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/5"
          >
            {cancelLabel}
          </button>
          <button type="submit" disabled={loading || !noteValid} className={confirmBtnClass}>
            {loading && <InlineSpinner size="sm" />}
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  )
}

