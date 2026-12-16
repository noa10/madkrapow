'use client'

import { useState, useMemo } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useCheckoutStore } from '@/stores/checkout'
import {
  dayWindows,
  getStoreTime,
  isValidDayHours,
  storeWallClockToInstant,
  timeToMinutes,
  type DayHours,
  type DayKey,
  type OperatingHours,
} from '@/lib/utils/operating-hours'

interface StoreDate {
  day: DayKey
  year: number
  /** 0-based, like `Date#getMonth`. */
  month: number
  dayOfMonth: number
  daysAway: number
  isoDate: string
}

interface TimeSlotPickerProps {
  operatingHours: OperatingHours | null
  kitchenLeadMinutes: number
}

function formatClock(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const period = h >= 12 ? 'PM' : 'AM'
  const displayHour = h > 12 ? h - 12 : h === 0 ? 12 : h
  return `${displayHour}:${String(minutes).padStart(2, '0')} ${period}`
}

function toIsoDate(year: number, month: number, dayOfMonth: number): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${year}-${pad(month + 1)}-${pad(dayOfMonth)}`
}

/** Store calendar days in the next week that have usable hours. */
function getAvailableDates(operatingHours: OperatingHours | null): StoreDate[] {
  if (!operatingHours) return []

  const dates: StoreDate[] = []
  const now = new Date()

  for (let i = 0; i < 7; i++) {
    // KL has no DST, so a 24-hour step keeps the same wall-clock time.
    const storeTime = getStoreTime(new Date(now.getTime() + i * 86_400_000))
    const dayHours = operatingHours[storeTime.day]

    if (isValidDayHours(dayHours)) {
      dates.push({
        day: storeTime.day,
        year: storeTime.year,
        month: storeTime.month,
        dayOfMonth: storeTime.dayOfMonth,
        daysAway: i,
        isoDate: toIsoDate(
          storeTime.year,
          storeTime.month,
          storeTime.dayOfMonth
        ),
      })
    }
  }

  return dates
}

/** Hourly slots for one store day, as instants, skipping past the lead time. */
function generateTimeSlots(
  dayHours: DayHours | null,
  storeDate: StoreDate,
  kitchenLeadMinutes: number
): Array<{ start: string; end: string; label: string }> {
  if (!isValidDayHours(dayHours)) return []

  const minTime = new Date(Date.now() + kitchenLeadMinutes * 60 * 1000)

  const slots: Array<{ start: string; end: string; label: string }> = []

  // Each service window gets its own hourly grid anchored to its opening
  // minute, so a lunch/dinner split offers dinner slots too (11:30-22:00 still
  // never offers a slot before the store opens).
  for (const window of dayWindows(dayHours)) {
    const openMinutes = timeToMinutes(window.open)!
    const closeMinutes = timeToMinutes(window.close)!

    for (let start = openMinutes; start + 60 <= closeMinutes; start += 60) {
      const end = start + 60
      const slotStart = storeWallClockToInstant(
        storeDate,
        `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`
      )
      const slotEnd = storeWallClockToInstant(
        storeDate,
        `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`
      )

      if (slotStart < minTime) continue

      slots.push({
        start: slotStart.toISOString(),
        end: slotEnd.toISOString(),
        label: `${formatClock(start)} - ${formatClock(end)}`,
      })
    }
  }

  return slots
}

function formatDateShort(storeDate: StoreDate): string {
  if (storeDate.daysAway === 0) return 'Today'
  if (storeDate.daysAway === 1) return 'Tomorrow'

  return new Date(
    Date.UTC(storeDate.year, storeDate.month, storeDate.dayOfMonth)
  ).toLocaleDateString('en-MY', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

export function TimeSlotPicker({
  operatingHours,
  kitchenLeadMinutes,
}: TimeSlotPickerProps) {
  const scheduledWindow = useCheckoutStore((state) => state.scheduled_window)
  const setScheduledWindow = useCheckoutStore((state) => state.setScheduledWindow)

  const availableDates = useMemo(
    () => getAvailableDates(operatingHours),
    [operatingHours]
  )

  const [selectedDateIndex, setSelectedDateIndex] = useState(0)
  const selectedDate = availableDates[selectedDateIndex] ?? availableDates[0]

  const timeSlots = useMemo(() => {
    if (!selectedDate || !operatingHours) return []
    const dayHours = operatingHours[selectedDate.day] ?? null
    return generateTimeSlots(
      dayHours,
      selectedDate,
      kitchenLeadMinutes
    )
  }, [selectedDate, operatingHours, kitchenLeadMinutes])

  const handleSlotSelect = (slot: { start: string; end: string; label: string }) => {
    if (!selectedDate) return
    setScheduledWindow({
      date: selectedDate.isoDate,
      window_start: slot.start,
      window_end: slot.end,
      label: slot.label,
    })
  }

  const isSelected = (slotStart: string) => {
    return scheduledWindow?.window_start === slotStart
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSelectedDateIndex(Math.max(0, selectedDateIndex - 1))}
          disabled={selectedDateIndex === 0}
          aria-label="Previous date"
          className="h-11 w-11"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="font-medium">
          {selectedDate ? formatDateShort(selectedDate) : 'Select date'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            setSelectedDateIndex(
              Math.min(availableDates.length - 1, selectedDateIndex + 1)
            )
          }
          disabled={selectedDateIndex >= availableDates.length - 1}
          aria-label="Next date"
          className="h-11 w-11"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2">
        {availableDates.map((date, index) => (
          <button
            key={date.isoDate}
            onClick={() => setSelectedDateIndex(index)}
            aria-pressed={index === selectedDateIndex}
            className={cn(
              'flex-shrink-0 px-3 py-2 rounded-lg text-sm font-medium transition-colors min-h-[44px] active:scale-[0.98]',
              index === selectedDateIndex
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground hover:bg-muted/80'
            )}
          >
            {formatDateShort(date)}
          </button>
        ))}
      </div>

      {timeSlots.length === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-4">
          No available time slots for this date.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {timeSlots.map((slot) => (
            <button
              key={slot.start}
              onClick={() => handleSlotSelect(slot)}
              aria-pressed={isSelected(slot.start)}
              className={cn(
                'px-3 py-3 rounded-lg text-sm font-medium transition-all border min-h-[44px] active:scale-[0.98]',
                isSelected(slot.start)
                  ? 'bg-primary text-primary-foreground border-primary shadow-[0_10px_24px_-12px_var(--accent)]'
                  : 'bg-background text-foreground border-border hover:border-primary'
              )}
            >
              {slot.label}
            </button>
          ))}
        </div>
      )}

      {scheduledWindow && selectedDate && (
        <p className="text-sm text-muted-foreground">
          Selected: {formatDateShort(selectedDate)} at {scheduledWindow.label}
        </p>
      )}
    </div>
  )
}
