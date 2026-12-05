"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, Package, X, Ban, BadgeDollarSign, ChefHat, CheckCircle2 } from "lucide-react";
import { getAdminAuth, getCachedAdminAuth, subscribeAdminAuth } from "@/lib/admin/role-cache";
import {
  TERMINAL_STATUSES,
  isStaffCompletedPickup,
  parseOrderStatus,
} from "@/lib/orders/status";
import {
  createRequestId,
  postOrderStatus,
} from "@/lib/orders/status-request";
import { getCancelAvailability } from "@/lib/orders/transition-ui";

interface StatusTransitionButtonsProps {
  orderId: string;
  currentStatus: string;
  isGrabFood?: boolean;
  source?: string | null;
  deliveryType?: string | null;
  kitchenStatus?: string | null;
  onStatusUpdate?: (newStatus: string) => void;
}

interface FlowStep {
  status: string;
  label: string;
  icon: React.ElementType;
  next: string;
}

const STATUS_FLOW: FlowStep[] = [
  { status: "pending", label: "Mark as Paid", icon: BadgeDollarSign, next: "paid" },
  { status: "paid", label: "Start Preparing", icon: ChefHat, next: "preparing" },
  { status: "preparing", label: "Mark Ready", icon: Package, next: "ready" },
];

export function StatusTransitionButtons({
  orderId,
  currentStatus,
  isGrabFood = false,
  source,
  deliveryType,
  kitchenStatus,
  onStatusUpdate,
}: StatusTransitionButtonsProps) {
  const [forwardLoading, setForwardLoading] = useState(false);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState(() => getCachedAdminAuth()?.role ?? null);

  // Latest status the parent has shown us. The detail page refetches on
  // realtime order updates, so an in-flight rollback must not overwrite a
  // newer status that arrived while the request was pending.
  const currentStatusRef = useRef(currentStatus);
  useEffect(() => {
    currentStatusRef.current = currentStatus;
  }, [currentStatus]);

  useEffect(() => {
    if (!isGrabFood) return;
    let active = true;
    const unsubscribe = subscribeAdminAuth((snapshot) => setRole(snapshot.role));
    void getAdminAuth()
      .then((snapshot) => { if (active) setRole(snapshot.role); })
      .catch(() => { if (active) setRole(null); });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [isGrabFood]);

  const canConfirmGrabReady =
    isGrabFood && (role === "admin" || role === "manager") &&
    (currentStatus === "paid" || currentStatus === "preparing");

  const currentStep = STATUS_FLOW.find((s) => s.status === currentStatus);
  const canForward = currentStep !== undefined;
  const { canCancel, isTerminal } = getCancelAvailability(currentStatus, {
    source,
    deliveryType,
    kitchenStatus,
  });
  // A store-fulfilled self-pickup can be stranded in `ready`; staff finish it
  // once the customer has collected. Aggregator pickups keep their callbacks.
  const canCompletePickup =
    currentStatus === "ready" && isStaffCompletedPickup(source, deliveryType);

  const handleTransition = useCallback(
    async (targetStatus: string, localReadyOnly = false) => {
      if (!orderId) return;

      setError(null);
      if (targetStatus === "cancelled") {
        setCancelLoading(true);
      } else {
        setForwardLoading(true);
      }

      // Optimistic: paint the target status now and roll back on failure, so
      // the detail page behaves like the orders list (shared transport with a
      // 10s timeout, a request id and canonical-status reconciliation).
      // Terminal targets are not painted: `isTerminal` would unmount this
      // button group and hide the spinner for the whole request.
      const parsedTarget = parseOrderStatus(targetStatus);
      const paintsOptimistically =
        parsedTarget !== "unknown" && !TERMINAL_STATUSES.has(parsedTarget);
      const previousStatus = currentStatus;
      if (paintsOptimistically) onStatusUpdate?.(targetStatus);

      const body: Record<string, unknown> = {
        status: targetStatus,
        request_id: createRequestId(),
      };
      if (localReadyOnly) body.alreadyMarkedReadyInGrab = true;

      const result = await postOrderStatus(orderId, body);

      if (!result.ok) {
        // Only roll back if the parent still shows the status this request
        // started from; a newer realtime status must win.
        if (paintsOptimistically && currentStatusRef.current === previousStatus) {
          onStatusUpdate?.(previousStatus);
        }
        setError(
          result.timedOut
            ? "The status update timed out. Please try again."
            : result.error || "Failed to update status"
        );
        setForwardLoading(false);
        setCancelLoading(false);
        return;
      }

      onStatusUpdate?.(result.status ?? targetStatus);
      setForwardLoading(false);
      setCancelLoading(false);
    },
    [orderId, onStatusUpdate, currentStatus]
  );

  if (
    isTerminal ||
    (!canForward && !canCancel && !canConfirmGrabReady && !canCompletePickup)
  ) {
    return null;
  }

  const ForwardIcon = currentStep?.icon ?? Package;
  const loading = forwardLoading || cancelLoading;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canForward && (
        <Button
          onClick={() => handleTransition(currentStep.next)}
          disabled={loading}
          className="gap-2"
        >
          {forwardLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ForwardIcon className="h-4 w-4" />
          )}
          {currentStep.label}
        </Button>
      )}

      {canCompletePickup && (
        <Button
          onClick={() => handleTransition("delivered")}
          disabled={loading}
          className="gap-2"
        >
          {forwardLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          Complete Order
        </Button>
      )}

      {canConfirmGrabReady && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (typeof window !== "undefined" && !window.confirm(
              "Only continue if you already marked this order Ready in the Grab Merchant app. " +
                "This updates Mad Krapow to Ready and will not notify Grab."
            )) return;
            void handleTransition("ready", true);
          }}
          disabled={loading}
          className="gap-2"
        >
          Already marked ready in Grab
        </Button>
      )}

      {canCancel && (
        <Button
          variant="destructive"
          size="sm"
          onClick={() => handleTransition("cancelled")}
          disabled={loading}
          className="gap-2"
        >
          {cancelLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Ban className="h-4 w-4" />
          )}
          Cancel Order
        </Button>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive w-full">
          <X className="h-4 w-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
