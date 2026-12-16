"use client"

import { useId, useRef } from "react"
import { SunMoon, X } from "lucide-react"
import { AppearanceControl } from "@/components/appearance/AppearanceControl"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function AdminAppearanceDialog({ collapsed }: { collapsed: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size={collapsed ? "icon" : "sm"}
        aria-label="Appearance"
        aria-haspopup="dialog"
        title={collapsed ? "Appearance" : undefined}
        className={cn(
          "shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:bg-white/5",
          !collapsed && "w-full justify-start px-3",
        )}
        onClick={() => dialog.current?.showModal()}
      >
        <SunMoon className="size-4" aria-hidden />
        {!collapsed && <span>Appearance</span>}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={title}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-border bg-card p-5 text-foreground shadow-2xl backdrop:bg-black/55"
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id={title} className="text-base font-semibold">Appearance</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close appearance"
            onClick={() => dialog.current?.close()}
          >
            <X className="size-4" aria-hidden />
          </Button>
        </div>
        <AppearanceControl variant="select" label="Color theme" />
      </dialog>
    </>
  )
}
