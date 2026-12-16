"use client"

import { useEffect } from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

interface ResponsiveSidebarProps {
  mobileOpen: boolean
  onMobileClose: () => void
  desktopWidth?: string
  mobileWidth?: string
  children: React.ReactNode
  mobileCloseButton?: boolean
  className?: string
  mobileClassName?: string
  desktopClassName?: string
}

export function ResponsiveSidebar({
  mobileOpen,
  onMobileClose,
  desktopWidth = "w-[260px]",
  mobileWidth = "w-[260px]",
  children,
  mobileCloseButton = true,
  className,
  mobileClassName,
  desktopClassName,
}: ResponsiveSidebarProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // An open native dialog (such as Personal Settings) gets Escape first.
      if (e.key === "Escape" && mobileOpen && !e.defaultPrevented && !document.querySelector("dialog[open]")) {
        onMobileClose()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [mobileOpen, onMobileClose])

  return (
    <>
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-foreground/35 backdrop-blur-sm lg:hidden dark:bg-black/50"
          onClick={onMobileClose}
        />
      )}

      {/* Desktop sidebar */}
      <aside
        className={cn(
          "fixed left-0 top-0 z-50 hidden h-[100dvh] flex-col bg-card/95 backdrop-blur-xl border-r border-border overflow-hidden lg:flex dark:bg-black/60 dark:border-white/8",
          desktopWidth,
          className,
          desktopClassName
        )}
      >
        {children}
      </aside>

      {/* Mobile sidebar */}
      {mobileOpen && (
        <aside
          className={cn(
            "fixed left-0 top-0 z-50 h-[100dvh] bg-card border-r border-border overflow-hidden lg:hidden dark:bg-surface-elevated dark:border-white/8",
            mobileWidth,
            className,
            mobileClassName
          )}
        >
          {mobileCloseButton && (
            <div className="absolute right-2 top-2">
              <button
                type="button"
                onClick={onMobileClose}
                className="rounded-lg p-2 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Close navigation menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          )}
          {children}
        </aside>
      )}
    </>
  )
}
