'use client'

import { normalizeAppearance } from '@/lib/appearance/theme'
import { cn } from '@/lib/utils'
import { useAppearance } from './AppearanceProvider'

const options = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const

type AppearanceControlProps = {
  className?: string
  variant?: 'segmented' | 'select'
  label?: string
}

export function AppearanceControl({
  className,
  variant = 'segmented',
  label = 'Appearance',
}: AppearanceControlProps) {
  const { preference, ready, setPreference } = useAppearance()

  if (variant === 'select') {
    return (
      <label className={cn('block min-w-0', className)}>
        <span className="sr-only">{label}</span>
        <select
          className="min-h-10 w-full rounded-lg border border-input bg-card px-2.5 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait disabled:opacity-100 disabled:[-webkit-text-fill-color:currentColor]"
          disabled={!ready}
          value={preference}
          onChange={(event) => setPreference(normalizeAppearance(event.currentTarget.value))}
        >
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
    )
  }

  return (
    <fieldset disabled={!ready} className={cn('min-w-0', className)}>
      <legend className="mb-2 text-sm font-semibold text-foreground">{label}</legend>
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface-2 p-1">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={preference === option.value}
            data-appearance-option={option.value}
            className="min-h-11 min-w-0 rounded-lg border border-transparent px-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-wait"
            onClick={() => setPreference(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  )
}
