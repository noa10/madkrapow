"use client";

import { useEffect, useState } from "react";
import { Clock, Pencil } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { OperatingHoursEditorDialog } from "./OperatingHoursEditorDialog";
import {
  findCurrentWindow,
  findNextWindowToday,
  formatDayHours12h,
  formatNextOpen12h,
  formatTime12h,
  getStoreStatus,
  getStoreTime,
  groupOperatingHours,
  listDayKeys,
  normalizeOperatingHours,
  type OperatingHours,
} from "@/lib/utils/operating-hours";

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

interface SaveResult {
  ok: boolean;
  error: string | null;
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
  const [source, setSource] = useState<"grabfood" | "store_settings">(
    "store_settings"
  );
  const [sync, setSync] = useState<HoursSyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  // Set after mount so the server and client render the same first frame.
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const applyLoaded = (data: HoursResponse) => {
    setHours(normalizeOperatingHours(data.hours));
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

  const send = async (
    body: Record<string, unknown>,
    successMessage: string
  ): Promise<SaveResult> => {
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
      return { ok: true, error: null };
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Failed to save operating hours";
      setError(message);
      return { ok: false, error: message };
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDraft = async (
    draft: OperatingHours
  ): Promise<string | null> => {
    const result = await send(
      { hours: draft },
      source === "grabfood"
        ? "Saved. Sending these hours to Grab now; customers keep Grab's hours until it accepts them."
        : "Business hours saved"
    );
    return result.ok ? null : result.error;
  };

  const handleUseGrabHours = () => {
    if (saving) return;
    const pending = sync?.pending ? normalizeOperatingHours(sync.pending) : null;
    void send(
      { hours: pending ?? hours, discard: true },
      "Using Grab's hours"
    );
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
            Business hours
          </CardTitle>
          <CardDescription>
            Set the hours customers can place orders.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-feedback-danger dark:text-red-500">
            {error ?? "Failed to load operating hours"}
          </p>
        </CardContent>
      </Card>
    );
  }

  const status = now ? getStoreStatus(hours, now) : null;
  const storeMinutes = now ? getStoreTime(now).minutes : 0;
  const currentWindow = status?.today
    ? findCurrentWindow(status.today, storeMinutes)
    : undefined;
  const nextWindow = status?.today
    ? findNextWindowToday(status.today, storeMinutes)
    : undefined;
  const groups = groupOperatingHours(hours);
  const openDays = listDayKeys().filter((day) => hours[day] !== null).length;
  const hasPending = Boolean(sync?.pending);
  const syncMessage = source === "grabfood" && sync ? describeSync(sync) : null;

  const statusDetail = status
    ? status.isOpen && currentWindow
      ? `Closes at ${formatTime12h(currentWindow.close)}${
          nextWindow
            ? ` · Reopens at ${formatTime12h(nextWindow.open)}`
            : ""
        }`
      : status.nextOpen
        ? formatNextOpen12h(status.nextOpen)
        : "No upcoming opening"
    : "Checking store status…";

  return (
    <Card className="bg-card border-border shadow-sm rounded-xl">
      <CardHeader className="pb-4">
        <CardTitle className="font-display flex items-center gap-2">
          <Clock className="h-5 w-5" />
          Business hours
        </CardTitle>
        <CardDescription>
          Set when customers can order. Times are Kuala Lumpur time and apply to
          the website, mobile app, merchant app and bots.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {source === "grabfood" && sync && (
          <div
            className={cn(
              "rounded-lg border p-3 text-sm",
              hasPending
                ? "border-feedback-warning-border dark:border-amber-500/40 bg-feedback-warning-soft dark:bg-amber-500/5 text-feedback-warning dark:text-amber-600"
                : "border-border text-muted-foreground"
            )}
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

        <div className="rounded-xl border border-border bg-background/40 p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold",
                status?.isOpen
                  ? "border-feedback-success-border dark:border-emerald-500/30 bg-feedback-success-soft dark:bg-emerald-500/10 text-feedback-success dark:text-emerald-400"
                  : "border-feedback-danger-border dark:border-red-500/30 bg-feedback-danger-soft dark:bg-red-500/10 text-feedback-danger dark:text-red-400"
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {status?.isOpen ? "Open now" : "Closed now"}
            </span>
            <span className="text-sm text-muted-foreground">{statusDetail}</span>
          </div>

          <div className="mt-3 border-t border-border">
            {groups.map((group) => (
              <div
                key={group.label}
                className="flex items-start justify-between gap-4 border-b border-border py-2.5 last:border-b-0 last:pb-0"
              >
                <span className="text-sm font-medium">{group.label}</span>
                <span
                  className={cn(
                    "max-w-[62%] text-right text-sm leading-snug",
                    group.hours ? "text-muted-foreground" : "text-feedback-danger dark:text-red-400"
                  )}
                >
                  {formatDayHours12h(group.hours)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {openDays} of 7 days open. Orders are only accepted during these
            hours.
          </p>
          <Button
            className="w-full sm:w-auto"
            onClick={() => {
              setSuccess(null);
              setEditorOpen(true);
            }}
            disabled={saving}
          >
            <Pencil className="h-4 w-4" />
            Edit business hours
          </Button>
        </div>

        {error && <p className="text-sm text-feedback-danger dark:text-red-500">{error}</p>}
        {success && <p className="text-sm text-feedback-success dark:text-emerald-500">{success}</p>}
      </CardContent>

      {editorOpen && (
        <OperatingHoursEditorDialog
          initialHours={hours}
          grabOwned={source === "grabfood"}
          syncMessage={syncMessage}
          saving={saving}
          onClose={() => setEditorOpen(false)}
          onSave={handleSaveDraft}
        />
      )}
    </Card>
  );
}
