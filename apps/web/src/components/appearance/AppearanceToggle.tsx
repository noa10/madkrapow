'use client'

import { Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useAppearance } from './AppearanceProvider'

export function AppearanceToggle({ className }: { className?: string }) {
  const { theme, ready, setPreference } = useAppearance()
  const next = theme === 'dark' ? 'light' : 'dark'
  const label = next === 'light' ? 'Switch to Light' : 'Switch to Dark'

  return (
    <Button
      type="button"
      size="icon"
      variant="outline"
      aria-label={label}
      title={ready ? label : undefined}
      disabled={!ready}
      className={cn('size-11 shrink-0 rounded-full text-foreground disabled:opacity-100', className)}
      onClick={() => setPreference(next)}
    >
      {/* The prepaint theme determines the icon even before this hydrates. */}
      <Sun aria-hidden className="hidden dark:block" />
      <Moon aria-hidden className="dark:hidden" />
    </Button>
  )
}
