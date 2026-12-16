"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";

type ClaimState = "none" | "pending" | "sent" | "failed" | "uncertain";

interface GrabReadyPayload {
  state: ClaimState;
  updatedAt: string | null;
  stale: boolean;
  needsReview: boolean;
  canRetry: boolean;
  orderStatus: string | null;
}

const VISIBLE_STATUSES = new Set(["ready", "picked_up", "delivered"]);

/**
 * Shows whether Grab has been told a GrabFood order is ready.
 *
 * The local status is committed before the provider call, so this badge is the
 * only place staff can see that the notification still needs attention. A
 * failed or uncertain claim offers an explicit retry, matching the existing
 * "check the Grab merchant app first" rule.
 */
export function GrabReadyStatus({
  orderId,
  orderSource,
  orderStatus,
}: {
  orderId: string;
  orderSource: string;
  orderStatus: string;
}) {
  const [payload, setPayload] = useState<GrabReadyPayload | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/admin/orders/${orderId}/grab-ready`, {
        cache: "no-store",
      });
      if (!response.ok) return;
      setPayload((await response.json()) as GrabReadyPayload);
    } catch {
      // Keep the last known state; the next poll retries.
    }
  }, [orderId]);

  const visible = orderSource === "grabfood" && VISIBLE_STATUSES.has(orderStatus);

  useEffect(() => {
    if (!visible) return;
    void load();
    // Once Grab has accepted the notification there is nothing left to poll.
    if (payload?.state === "sent") return;
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [visible, load, payload?.state]);

  const retry = useCallback(async () => {
    setRetrying(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/integrations/grabfood/orders/${orderId}/ready`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ retryUncertain: true }),
        }
      );
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(body.error ?? "Could not retry the Grab notification.");
        return;
      }
      await load();
    } catch {
      setError("Could not retry the Grab notification.");
    } finally {
      setRetrying(false);
    }
  }, [orderId, load]);

  if (!visible || !payload) return null;
  // Historical delivered orders predate the claim table; don't label them as a
  // missed notification or offer a retry that can no longer succeed.
  if (payload.state === "none" && orderStatus !== "ready") return null;

  const sent = payload.state === "sent";
  const pending = payload.state === "pending" && !payload.stale;
  const needsAttention = payload.needsReview || payload.state === "none";

  return (
    <Card className={needsAttention ? "border-amber-400 bg-feedback-warning-soft dark:bg-amber-50/60" : undefined}>
      <CardContent className="flex flex-wrap items-center gap-3 py-4">
        {sent ? (
          <CheckCircle2 className="h-5 w-5 text-feedback-success dark:text-emerald-600" />
        ) : pending ? (
          <Loader2 className="h-5 w-5 animate-spin text-feedback-warning dark:text-amber-600" />
        ) : (
          <AlertTriangle className="h-5 w-5 text-feedback-warning dark:text-amber-600" />
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">Grab notification</span>
            <Badge
              variant={needsAttention ? "destructive" : "secondary"}
              className={sent ? "border-emerald-600 bg-emerald-50 text-emerald-700" : undefined}
            >
              {sent
                ? "Ready sent"
                : pending
                  ? "Sending"
                  : payload.state === "uncertain" || payload.stale
                    ? "Check Grab app"
                    : payload.state === "failed"
                      ? "Failed"
                      : "Not sent"}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {sent
              ? "Grab accepted Mark Ready. No further action needed."
              : pending
                ? "Grab is being notified in the background. This page updates automatically."
                : payload.state === "uncertain" || payload.stale
                  ? "Grab may have received Mark Ready. Check the Grab merchant app before retrying."
                  : "The order is ready locally, but Grab has not been notified. Retry to send it."}
          </p>
          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
        </div>

        {!sent && payload.canRetry && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retry}
            disabled={retrying}
          >
            {retrying ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-1 h-4 w-4" />
            )}
            {payload.state === "uncertain" || payload.stale
              ? "Retry after checking Grab"
              : "Retry notification"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
