"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Clock,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  cloneOperatingHours,
  dayWindows,
  formatDayHours12h,
  formatDayName,
  formatTime12h,
  isValidTimeString,
  listDayKeys,
  operatingHoursEqual,
  timeToMinutes,
  type DayHours,
  type DayKey,
  type OperatingHours,
} from "@/lib/utils/operating-hours";

const DAY_LETTERS: Record<DayKey, string> = {
  mon: "M",
  tue: "T",
  wed: "W",
  thu: "T",
  fri: "F",
  sat: "S",
  sun: "S",
};

const DEFAULT_PERIOD = { open: "11:00", close: "22:00" };

interface PeriodDraft {
  open: string;
  close: string;
}

interface DayDraft {
  closed: boolean;
  periods: PeriodDraft[];
}

interface OperatingHoursEditorDialogProps {
  initialHours: OperatingHours;
  grabOwned: boolean;
  syncMessage: string | null;
  saving: boolean;
  onClose: () => void;
  onSave: (hours: OperatingHours) => Promise<string | null>;
}

function minutesToTime(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function dayDraftFrom(hours: DayHours | null | undefined): DayDraft {
  const windows = dayWindows(hours);
  if (windows.length === 0) {
    return { closed: true, periods: [{ ...DEFAULT_PERIOD }] };
  }
  return {
    closed: false,
    periods: windows.map((window) => ({
      open: window.open,
      close: window.close,
    })),
  };
}

function hoursFromDraft(draft: DayDraft): DayHours | null {
  if (draft.closed) return null;
  const [first, second] = draft.periods;
  if (!first) return null;
  return {
    open: first.open,
    close: first.close,
    ...(second ? { open2: second.open, close2: second.close } : {}),
  };
}

function validateDayHours(hours: DayHours | null): string | null {
  if (hours === null) return null;
  if (!isValidTimeString(hours.open) || !isValidTimeString(hours.close)) {
    return "Enter an opening and closing time.";
  }
  if (timeToMinutes(hours.open)! >= timeToMinutes(hours.close)!) {
    return "Closing time must be after opening time.";
  }
  if (hours.open2 !== undefined || hours.close2 !== undefined) {
    if (!isValidTimeString(hours.open2) || !isValidTimeString(hours.close2)) {
      return "Enter both times for the second period.";
    }
    if (timeToMinutes(hours.open2)! < timeToMinutes(hours.close)!) {
      return "The second period must start after the first one closes.";
    }
    if (timeToMinutes(hours.open2)! >= timeToMinutes(hours.close2)!) {
      return "The second closing time must be after its opening time.";
    }
  }
  return null;
}

function validateDayDraft(draft: DayDraft): string | null {
  if (draft.closed) return null;
  if (draft.periods.length === 0) return "Add at least one service period.";
  return validateDayHours(hoursFromDraft(draft));
}

function validateHours(hours: OperatingHours): string | null {
  const days = listDayKeys();
  const openDays = days.filter((day) => hours[day] !== null);
  if (openDays.length === 0) {
    return "Keep at least one open day so customers can order.";
  }
  for (const day of openDays) {
    const problem = validateDayHours(hours[day] ?? null);
    if (problem) return `${formatDayName(day)}: ${problem}`;
  }
  return null;
}

export function OperatingHoursEditorDialog({
  initialHours,
  grabOwned,
  syncMessage,
  saving,
  onClose,
  onSave,
}: OperatingHoursEditorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<OperatingHours>(() =>
    cloneOperatingHours(initialHours)
  );
  const [view, setView] = useState<"week" | "day">("week");
  const [selectedDays, setSelectedDays] = useState<DayKey[]>([]);
  const [dayDraft, setDayDraft] = useState<DayDraft>(() =>
    dayDraftFrom(null)
  );
  const [dayError, setDayError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savePendingRef = useRef(false);
  const dirty = !operatingHoursEqual(draft, initialHours);
  const problem = validateHours(draft);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const requestClose = () => {
    if (saving || savePendingRef.current) return;
    if (
      dirty &&
      !window.confirm("Discard unsaved changes to business hours?")
    ) {
      return;
    }
    dialogRef.current?.close();
  };

  const openDayForm = (days: DayKey[]) => {
    const seed =
      days
        .map((day) => draft[day])
        .find((value): value is DayHours => Boolean(value)) ?? null;
    setSelectedDays(days);
    setDayDraft(dayDraftFrom(seed));
    setDayError(null);
    setView("day");
  };

  const toggleDay = (day: DayKey) => {
    setSelectedDays((current) => {
      if (current.includes(day)) {
        return current.length === 1
          ? current
          : current.filter((value) => value !== day);
      }
      return [...current, day];
    });
    setDayError(null);
  };

  const updatePeriod = (
    index: number,
    field: keyof PeriodDraft,
    value: string
  ) => {
    setDayDraft((current) => ({
      ...current,
      periods: current.periods.map((period, periodIndex) =>
        periodIndex === index ? { ...period, [field]: value } : period
      ),
    }));
    setDayError(null);
  };

  const firstClose = dayDraft.periods[0]?.close ?? "";
  const firstCloseMinutes = timeToMinutes(firstClose);
  const canAddPeriod =
    !dayDraft.closed &&
    dayDraft.periods.length < 2 &&
    firstCloseMinutes !== null &&
    firstCloseMinutes < 23 * 60;

  const addPeriod = () => {
    if (!canAddPeriod || firstCloseMinutes === null) return;
    const start = Math.max(firstCloseMinutes, 17 * 60);
    const end = Math.min(start + 60, 23 * 60 + 59);
    setDayDraft((current) => ({
      ...current,
      periods: [
        ...current.periods,
        { open: minutesToTime(start), close: minutesToTime(end) },
      ],
    }));
    setDayError(null);
  };

  const removePeriod = (index: number) => {
    if (index === 0) return;
    setDayDraft((current) => ({
      ...current,
      periods: current.periods.filter(
        (_, periodIndex) => periodIndex !== index
      ),
    }));
    setDayError(null);
  };

  const applyDayForm = () => {
    if (selectedDays.length === 0) {
      setDayError("Select at least one day.");
      return;
    }
    const problem = validateDayDraft(dayDraft);
    if (problem) {
      setDayError(problem);
      return;
    }

    const hours = hoursFromDraft(dayDraft);
    setDraft((current) => {
      const next = cloneOperatingHours(current);
      for (const day of selectedDays) {
        next[day] = hours ? { ...hours } : null;
      }
      return next;
    });
    setView("week");
    setDayError(null);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (saving || savePendingRef.current || !dirty) return;
    if (problem) {
      setSaveError(problem);
      return;
    }
    setSaveError(null);
    savePendingRef.current = true;
    try {
      const failure = await onSave(cloneOperatingHours(draft));
      if (!failure) {
        dialogRef.current?.close();
        return;
      }
      setSaveError(failure);
    } catch (e) {
      setSaveError(
        e instanceof Error ? e.message : "Failed to save business hours"
      );
    } finally {
      savePendingRef.current = false;
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="operating-hours-dialog-title"
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) requestClose();
      }}
      className={cn(
        "m-auto w-[calc(100%-2rem)] max-w-2xl border-none bg-transparent p-0",
        "backdrop:bg-black/60 backdrop:backdrop-blur-sm",
        "open:animate-fade-in-up"
      )}
    >
      <div className="flex max-h-[90vh] flex-col overflow-hidden rounded-2xl border border-border dark:border-white/10 bg-card text-card-foreground shadow-2xl shadow-black/50">
        <header className="flex items-start gap-3 border-b border-border p-4 sm:p-5">
          {view === "day" ? (
            <button
              type="button"
              onClick={() => {
                if (!saving) setView("week");
              }}
              disabled={saving}
              className="mt-0.5 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 dark:hover:bg-white/5 hover:text-foreground disabled:opacity-50"
              aria-label="Back to all days"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          ) : (
            <div className="mt-0.5 rounded-lg bg-primary/10 p-1.5 text-primary">
              <Clock className="h-5 w-5" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <h2
              id="operating-hours-dialog-title"
              className="text-base font-semibold"
            >
              {view === "day" ? "Select days & time" : "Edit business hours"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {view === "day"
                ? "Pick one or more days, then set the same hours for each."
                : "Set when customers can order. Times are Kuala Lumpur time."}
            </p>
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 dark:hover:bg-white/5 hover:text-foreground disabled:opacity-50"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {view === "week" ? (
            <div className="space-y-5">
              {(grabOwned || syncMessage) && (
                <div className="rounded-xl border border-feedback-warning-border dark:border-amber-500/30 bg-feedback-warning-soft dark:bg-amber-500/5 p-3 text-sm text-feedback-warning dark:text-amber-200/90">
                  <p className="font-medium text-feedback-warning dark:text-amber-300">
                    GrabFood controls this schedule
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-feedback-warning dark:text-amber-200/80">
                    {syncMessage ??
                      "Saving stages a change for Grab. Customers keep seeing Grab's hours until it is accepted."}
                  </p>
                </div>
              )}

              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Quick edit
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openDayForm(listDayKeys())}
                    disabled={saving}
                  >
                    All days
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      openDayForm(["mon", "tue", "wed", "thu", "fri"])
                    }
                    disabled={saving}
                  >
                    Mon – Fri
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openDayForm(["sat", "sun"])}
                    disabled={saving}
                  >
                    Sat – Sun
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  A preset copies the first open day&apos;s hours to the selected
                  days. You can adjust them before applying.
                </p>
              </div>

              <div className="overflow-hidden rounded-xl border border-border">
                {listDayKeys().map((day, index) => {
                  const hours = draft[day] ?? null;
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => openDayForm([day])}
                      disabled={saving}
                      className={cn(
                        "flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors",
                        "hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        "disabled:cursor-not-allowed disabled:opacity-60",
                        index > 0 && "border-t border-border"
                      )}
                      aria-label={`Edit ${formatDayName(day)}`}
                    >
                      <span className="min-w-0 flex-1 font-medium">
                        {formatDayName(day)}
                      </span>
                      <span
                        className={cn(
                          "max-w-[62%] text-right text-sm leading-snug",
                          hours ? "text-muted-foreground" : "text-feedback-danger dark:text-red-400"
                        )}
                      >
                        {formatDayHours12h(hours)}
                      </span>
                      <Pencil className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  );
                })}
              </div>

              <p className="text-xs text-muted-foreground">
                Tap a day to edit it, or use a preset to apply the same hours to
                several days. Changes are not saved until you press Save.
              </p>
              {problem && (
                <p className="rounded-lg border border-feedback-warning-border dark:border-amber-500/30 bg-feedback-warning-soft dark:bg-amber-500/5 px-3 py-2 text-sm text-feedback-warning dark:text-amber-300">
                  {problem}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Days
                </p>
                <div className="grid grid-cols-7 gap-2">
                  {listDayKeys().map((day) => {
                    const selected = selectedDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={selected}
                        aria-label={formatDayName(day)}
                        onClick={() => toggleDay(day)}
                        className={cn(
                          "flex h-11 items-center justify-center rounded-full border text-sm font-semibold transition-colors",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground hover:border-primary/50 hover:text-foreground"
                        )}
                      >
                        {DAY_LETTERS[day]}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {selectedDays.length === 1
                    ? formatDayName(selectedDays[0])
                    : `${selectedDays.length} days selected`}
                </p>
              </div>

              <div className="flex items-start justify-between gap-4 rounded-xl border border-border p-4">
                <div className="space-y-1">
                  <Label htmlFor="day-closed">Closed all day</Label>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Customers cannot place orders on the selected days.
                  </p>
                </div>
                <Switch
                  id="day-closed"
                  checked={dayDraft.closed}
                  onCheckedChange={(checked) => {
                    setDayDraft((current) => ({
                      ...current,
                      closed: checked,
                    }));
                    setDayError(null);
                  }}
                />
              </div>

              {!dayDraft.closed && (
                <div className="space-y-3">
                  {dayDraft.periods.map((period, index) => (
                    <div
                      key={index}
                      className="rounded-xl border border-border p-3"
                    >
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          {index === 0 ? "Service period" : "Second period"}
                        </p>
                        {index > 0 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-muted-foreground"
                            onClick={() => removePeriod(index)}
                            aria-label="Remove second period"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label htmlFor={`period-${index}-open`}>Opens</Label>
                          <Input
                            id={`period-${index}-open`}
                            type="time"
                            step="900"
                            value={period.open}
                            onChange={(event) =>
                              updatePeriod(index, "open", event.target.value)
                            }
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor={`period-${index}-close`}>Closes</Label>
                          <Input
                            id={`period-${index}-close`}
                            type="time"
                            step="900"
                            value={period.close}
                            onChange={(event) =>
                              updatePeriod(index, "close", event.target.value)
                            }
                          />
                        </div>
                      </div>
                      {isValidTimeString(period.open) &&
                        isValidTimeString(period.close) && (
                          <p className="mt-2 text-xs text-muted-foreground">
                            {formatTime12h(period.open)} –{" "}
                            {formatTime12h(period.close)}
                          </p>
                        )}
                    </div>
                  ))}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addPeriod}
                    disabled={!canAddPeriod}
                  >
                    <Plus className="h-4 w-4" />
                    {dayDraft.periods.length >= 2
                      ? "Two periods is the maximum"
                      : "Add another period"}
                  </Button>
                  {!canAddPeriod && dayDraft.periods.length < 2 && (
                    <p className="text-xs text-muted-foreground">
                      The first period must close before 11:00 PM to add another
                      period.
                    </p>
                  )}
                </div>
              )}

              {dayError && (
                <p className="rounded-lg border border-feedback-danger-border dark:border-red-500/30 bg-feedback-danger-soft dark:bg-red-500/5 px-3 py-2 text-sm text-feedback-danger dark:text-red-400">
                  {dayError}
                </p>
              )}
            </div>
          )}
        </div>

        <footer className="border-t border-border p-4 sm:p-5">
          {saveError && (
            <p className="mb-3 rounded-lg border border-feedback-danger-border dark:border-red-500/30 bg-feedback-danger-soft dark:bg-red-500/5 px-3 py-2 text-sm text-feedback-danger dark:text-red-400">
              {saveError}
            </p>
          )}
          <div className="flex items-center justify-end gap-3">
            {view === "week" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={requestClose}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || !dirty || Boolean(problem)}
                >
                  {saving ? "Saving..." : "Save changes"}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setView("week");
                    setDayError(null);
                  }}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="button" onClick={applyDayForm} disabled={saving}>
                  {selectedDays.length === 1
                    ? `Apply to ${formatDayName(selectedDays[0])}`
                    : `Apply to ${selectedDays.length} days`}
                </Button>
              </>
            )}
          </div>
        </footer>
      </div>
    </dialog>
  );
}
