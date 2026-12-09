"use client";

import { useEffect, useState } from "react";
import { Clock, Plus } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  formatDayName,
  listDayKeys,
  normalizeOperatingHours,
  type DayHours,
  type DayKey,
  type OperatingHours,
} from "@/lib/utils/operating-hours";

/** Used when a closed day is switched back on, before any saved values. */
const DEFAULT_DAY: DayHours = { open: "11:00", close: "22:00" };

function formatMinutes(total: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/**
 * A sensible second window: the dinner hour when the day already closes before
 * it, otherwise straight after the first window. Never before `close` (the
 * windows may not overlap) and never after 22:00 so it still ends by 23:00.
 */
function defaultSecondWindow(day: DayHours): Pick<DayHours, "open2" | "close2"> {
  const [hours, minutes] = day.close.split(":").map(Number);
  const closeMinutes = hours * 60 + minutes;
  const start = Math.min(Math.max(closeMinutes, 17 * 60), 22 * 60);
  return { open2: formatMinutes(start), close2: formatMinutes(start + 60) };
}

/**
 * True when a second window still fits: it must start at or after the first
 * one closes and end before midnight, so a day closing at 23:00 cannot have
 * one. HH:MM strings compare correctly for zero-padded 24-hour times.
 */
function canAddSecondWindow(day: DayHours): boolean {
  return day.close <= "22:59";
}

/**
 * Validation message for one day, or null when it is usable.
 *
 * A split day is valid when the second window starts at or after the first one
 * closes and still ends before midnight — the same rules the API enforces.
 */
function dayError(day: DayHours): string | null {
  // A cleared time input comes through as an empty string.
  if (!day.open || !day.close) {
    return "needs an opening and a closing time";
  }
  // HH:MM compares correctly as a string for zero-padded 24-hour times.
  if (day.open >= day.close) {
    return "closes before it opens — set a closing time after the opening time";
  }
  const hasSecond = day.open2 !== undefined || day.close2 !== undefined;
  if (!hasSecond) return null;
  if (!day.open2 || !day.close2) {
    return "needs a start and an end for the second window";
  }
  if (day.open2 < day.close) {
    return "starts its second window before the first one closes";
  }
  if (day.open2 >= day.close2) {
    return "closes its second window before it opens";
  }
  return null;
}

/** Sync state reported by the API while GrabFood owns the schedule. */
interface HoursSyncStatus {
  pending: unknown | null;
  pendingAt: string | null;
  lastPulled: unknown | null;
  lastPulledAt: string | null;
  lastPushed: unknown | null;
  lastPushedAt: string | null;
  lastError: string | null;
  attempts: number;
  pushesUsed: number;
  pushLimit: number;
  windowResetsAt: string | null;
}

interface HoursResponse {
  hours?: unknown;
  source?: "grabfood" | "store_settings";
  sync?: HoursSyncStatus | null;
  error?: string;
}

function formatMoment(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-MY", {
    timeZone: "Asia/Kuala_Lumpur",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * One line explaining what Grab will do with the current state.
 *
 * Grab caps opening-hours updates at five per 24 hours, so a save can sit
 * pending for a while: say so plainly instead of implying it is live.
 */
function describeSync(sync: HoursSyncStatus): string {
  if (sync.pending) {
    const at = formatMoment(sync.pendingAt);
    const next = sync.windowResetsAt
      ? `Grab accepts five changes a day; the next window opens ${formatMoment(
          sync.windowResetsAt
        )}.`
      : "It is sent to Grab on the next sync.";
    const failed =
      sync.attempts > 0
        ? ` Grab rejected the last attempt${sync.lastError ? `: ${sync.lastError}` : "."}`
        : "";
    return `Saved here, waiting for Grab to accept${at ? ` (staged ${at})` : ""}. Until then customers see Grab's hours. ${next}${failed}`;
  }
  const pulled = formatMoment(sync.lastPulledAt);
  return pulled
    ? `In sync with Grab (checked ${pulled}).`
    : "Waiting for the first sync with Grab.";
}

export function OperatingHoursSettingsCard() {
  const [hours, setHours] = useState<OperatingHours | null>(null);
  // What the server last confirmed; save is disabled until it differs.
  const [saved, setSaved] = useState<OperatingHours | null>(null);
  const [source, setSource] = useState<"grabfood" | "store_settings">(
    "store_settings"
  );
  const [sync, setSync] = useState<HoursSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const applyLoaded = (data: HoursResponse) => {
    const loaded = normalizeOperatingHours(data.hours);
    setHours(loaded);
    setSaved(loaded);
    setSource(data.source ?? "store_settings");
    setSync(data.sync ?? null);
  };

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const res = await fetch("/api/admin/operating-hours", {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as HoursResponse | null;
        if (!res.ok || !data?.hours) {
          throw new Error(data?.error ?? "Failed to load operating hours");
        }
        if (!active) return;
        applyLoaded(data);
        setError(null);
      } catch {
        if (active) setError("Failed to load operating hours");
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, []);

  const updateDay = (day: DayKey, value: DayHours | null) => {
    if (!hours) return;
    setHours({ ...hours, [day]: value });
    setSuccess(null);
  };

  const days = listDayKeys();
  const openDays = hours
    ? days.filter((day) => hours[day] !== null).length
    : 0;
  const invalidDay = hours
    ? days.find((day) => {
        const dayHours = hours[day] ?? null;
        return dayHours !== null && dayError(dayHours) !== null;
      })
    : undefined;
  const noOpenDays = hours !== null && openDays === 0;
  const dirty =
    hours !== null &&
    saved !== null &&
    JSON.stringify(hours) !== JSON.stringify(saved);
  const pending = sync?.pending ? normalizeOperatingHours(sync.pending) : null;
  const hasPending = pending !== null;

  const send = async (body: Record<string, unknown>, successMessage: string) => {
    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await fetch("/api/admin/operating-hours", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as
        | { success?: boolean; applied?: boolean; error?: string }
        | null;
      if (!res.ok) {
        throw new Error(data?.error ?? "Failed to save operating hours");
      }
      // Re-read so the card shows the authoritative state, not the draft.
      const refresh = await fetch("/api/admin/operating-hours", {
        cache: "no-store",
      });
      const refreshed = (await refresh.json().catch(() => null)) as
        | HoursResponse
        | null;
      if (refresh.ok && refreshed?.hours) applyLoaded(refreshed);
      setSuccess(successMessage);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to save operating hours"
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (!hours || saving || noOpenDays || invalidDay) return;
    void send(
      { hours },
      source === "grabfood"
        ? "Saved. Sending these hours to Grab now; customers keep Grab's hours until it accepts them."
        : "Operating hours saved"
    );
  };

  const handleUseGrabHours = () => {
    if (saving) return;
    void send({ hours: pending ?? saved, discard: true }, "Using Grab's hours");
  };

  if (loading) {
    return (
      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardContent className="p-6">
          <div className="animate-pulse space-y-4">
            <div className="h-4 bg-muted rounded w-1/3" />
            <div className="h-8 bg-muted rounded" />
            <div className="h-8 bg-muted rounded" />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!hours) {
    return (
      <Card className="bg-card border-border shadow-sm rounded-xl">
        <CardHeader>
          <CardTitle className="font-display flex items-center gap-2">
            <Clock className="h-5 w-5" />
            Store working hours
          </CardTitle>
          <CardDescription>
            Set the hours customers can place orders.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-red-500">
            {error ?? "Failed to load operating hours"}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="bg-card border-border shadow-sm rounded-xl">
      <CardHeader>
        <CardTitle className="font-display flex items-center gap-2">
          <Clock className="h-5 w-5" />
          Store working hours
        </CardTitle>
        <CardDescription>
          Times use store time (Kuala Lumpur). Orders are only accepted inside
          these windows — the website, mobile app, merchant app and bots all
          check the same ones. Switch a day off to close it all day, or add a
          second window when the kitchen closes between lunch and dinner.
          {source === "grabfood"
            ? " GrabFood owns this schedule: changes are sent to Grab and only take effect once Grab accepts them."
            : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {source === "grabfood" && sync && (
          <div
            className={`rounded-lg border p-3 text-sm ${
              hasPending
                ? "border-amber-500/40 bg-amber-500/5 text-amber-600"
                : "border-border text-muted-foreground"
            }`}
          >
            <p>{describeSync(sync)}</p>
            {hasPending && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={handleUseGrabHours}
                disabled={saving}
              >
                Use Grab&apos;s hours instead
              </Button>
            )}
          </div>
        )}

        {days.map((day) => {
          const dayHours = hours[day] ?? null;
          const hasSecondWindow =
            dayHours?.open2 !== undefined || dayHours?.close2 !== undefined;

          return (
            <div
              key={day}
              className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="flex items-center gap-3">
                <Switch
                  id={`hours-${day}`}
                  checked={dayHours !== null}
                  onCheckedChange={(checked) =>
                    updateDay(day, checked ? DEFAULT_DAY : null)
                  }
                />
                <Label htmlFor={`hours-${day}`} className="w-24">
                  {formatDayName(day)}
                </Label>
              </div>

              {dayHours ? (
                <div className="flex flex-col gap-1.5 sm:items-end">
                  <div className="flex items-center gap-2">
                    <Input
                      type="time"
                      aria-label={`${formatDayName(day)} opening time`}
                      value={dayHours.open}
                      onChange={(event) =>
                        updateDay(day, {
                          ...dayHours,
                          open: event.target.value,
                        })
                      }
                      className="w-32"
                    />
                    <span className="text-sm text-muted-foreground">to</span>
                    <Input
                      type="time"
                      aria-label={`${formatDayName(day)} closing time`}
                      value={dayHours.close}
                      onChange={(event) =>
                        updateDay(day, {
                          ...dayHours,
                          close: event.target.value,
                        })
                      }
                      className="w-32"
                    />
                  </div>

                  {hasSecondWindow ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        and again
                      </span>
                      <Input
                        type="time"
                        aria-label={`${formatDayName(day)} second opening time`}
                        value={dayHours.open2 ?? ""}
                        onChange={(event) =>
                          updateDay(day, {
                            ...dayHours,
                            open2: event.target.value,
                          })
                        }
                        className="w-32"
                      />
                      <span className="text-sm text-muted-foreground">to</span>
                      <Input
                        type="time"
                        aria-label={`${formatDayName(day)} second closing time`}
                        value={dayHours.close2 ?? ""}
                        onChange={(event) =>
                          updateDay(day, {
                            ...dayHours,
                            close2: event.target.value,
                          })
                        }
                        className="w-32"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateDay(day, {
                            open: dayHours.open,
                            close: dayHours.close,
                          })
                        }
                        aria-label={`Remove ${formatDayName(day)} second window`}
                      >
                        Remove
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-start text-muted-foreground"
                      disabled={!canAddSecondWindow(dayHours)}
                      onClick={() =>
                        updateDay(day, {
                          ...dayHours,
                          ...defaultSecondWindow(dayHours),
                        })
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {canAddSecondWindow(dayHours)
                        ? "Add second window"
                        : "Closes too late for a second window"}
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Closed all day</p>
              )}
            </div>
          );
        })}

        {noOpenDays && (
          <p className="text-sm text-amber-500">
            Keep at least one open day, otherwise customers cannot order.
          </p>
        )}
        {invalidDay && (
          <p className="text-sm text-amber-500">
            {formatDayName(invalidDay)}{" "}
            {dayError(hours[invalidDay] as DayHours)}
          </p>
        )}
        {error && <p className="text-sm text-red-500">{error}</p>}
        {success && <p className="text-sm text-emerald-500">{success}</p>}

        <Button
          onClick={handleSave}
          disabled={saving || !dirty || noOpenDays || Boolean(invalidDay)}
        >
          {saving
            ? "Saving..."
            : source === "grabfood"
              ? "Send to GrabFood"
              : "Save operating hours"}
        </Button>
      </CardContent>
    </Card>
  );
}
