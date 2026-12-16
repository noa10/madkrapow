"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import dynamic from "next/dynamic";
import { getBrowserClient } from "@/lib/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { format } from "date-fns";
import { MapPin, Phone, User, ArrowLeft, Zap, Loader2, Clock, CheckCircle, Globe, MessageCircle, MessageSquare, Smartphone, AlertTriangle, Printer } from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import { getOrderDisplayCode } from "@/lib/utils/order-code";
import { orderSubtotalCents, orderTotalCents } from "@/lib/orders/money";
import {
  mapOrderDetailPayload,
  type OrderDetailCustomer as CustomerInfo,
  type OrderDetailEvent as OrderEvent,
  type OrderDetailOrder as Order,
  type OrderDetailShipment,
} from "@/lib/orders/detail";
import { printJobInBrowser, type PrintJobType } from "@/lib/printing/client";
import { useToastStore } from "@/stores/toast";
import { StatusTransitionButtons } from "@/components/admin/StatusTransitionButtons";
import { BulkOrderReview } from "@/components/admin/BulkOrderReview";
import { AdminDriverTrackingCard } from "@/components/admin/AdminDriverTrackingCard";
import { GrabDeliveryStatusCard } from "@/components/admin/orders/GrabDeliveryStatusCard";
import { OrderItemNotes } from "@/components/admin/orders/OrderItemNotes";
import { PrintJobStatus } from "@/components/admin/orders/PrintJobStatus";
import { GrabReadyStatus } from "@/components/admin/orders/GrabReadyStatus";
import { ProviderBadges } from "@/components/orders/ProviderBadges";
import {
  ADMIN_STATUS_LABELS,
  STATUS_FLOW_STEPS,
  TERMINAL_STATUSES as SHARED_TERMINAL_STATUSES,
  parseOrderStatus,
  tailwindClassesFor,
  type OrderStatus,
} from "@/lib/orders/status";

const DeliveryMap = dynamic(
  () => import("@/components/order/DeliveryMap").then((mod) => mod.DeliveryMap),
  { ssr: false }
);

const STATUS_CONFIG: Record<string, { color: string; label: string }> = Object.fromEntries(
  (Object.keys(ADMIN_STATUS_LABELS) as OrderStatus[]).map((s) => [
    s,
    { color: tailwindClassesFor(s), label: ADMIN_STATUS_LABELS[s] },
  ])
);

const SOURCE_CONFIG: Record<string, { icon: React.ReactNode; label: string; color: string }> = {
  web: { icon: <Globe className="h-3 w-3" />, label: "Web", color: "bg-sky-100 text-sky-800" },
  telegram: { icon: <MessageCircle className="h-3 w-3" />, label: "Telegram", color: "bg-blue-100 text-blue-800" },
  whatsapp: { icon: <MessageSquare className="h-3 w-3" />, label: "WhatsApp", color: "bg-emerald-100 text-emerald-800" },
  mobile: { icon: <Smartphone className="h-3 w-3" />, label: "Mobile", color: "bg-violet-100 text-violet-800" },
};

const ORDER_FLOW_STEPS: { key: OrderStatus; label: string }[] = STATUS_FLOW_STEPS.map(
  (key) => ({ key, label: ADMIN_STATUS_LABELS[key] })
);

function getFlowStepIndex(status: string): number {
  return ORDER_FLOW_STEPS.findIndex((s) => s.key === status);
}

function isTerminalStatus(status: string): boolean {
  const parsed = parseOrderStatus(status);
  return parsed !== "unknown" && SHARED_TERMINAL_STATUSES.has(parsed);
}

function isPageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function getAddressString(address: Record<string, unknown> | null): string {
  if (!address) return 'No address'
  const parts = [
    address.address_line1 as string,
    address.address_line2 as string,
    address.city as string,
    address.state as string,
    address.postal_code as string,
  ].filter(Boolean)
  return parts.join(', ') || 'No address'
}

function formatPrice(cents: number): string {
  return `RM ${(cents / 100).toFixed(2)}`
}

function ReleaseNowButton({
  orderId,
  shipment,
  onSuccess,
}: {
  orderId: string
  shipment: {
    quotation_id: string | null
    stop_ids?: { pickup: string; dropoff: string } | null
  } | null
  onSuccess: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRelease = async () => {
    if (!shipment?.quotation_id) {
      setError('No quotation available. Please refresh the quote first.')
      return
    }
    if (!shipment.stop_ids?.pickup || !shipment.stop_ids?.dropoff) {
      setError('Missing delivery route information. Please refresh the quote.')
      return
    }

    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/shipping/lalamove/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_id: orderId,
          quotation_id: shipment.quotation_id,
          sender_stop_id: shipment.stop_ids.pickup,
          recipient_stop_id: shipment.stop_ids.dropoff,
        }),
      })

      const result = await res.json()

      if (!result.success) {
        setError(result.error || 'Failed to dispatch order')
        return
      }

      onSuccess()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" onClick={handleRelease} disabled={loading} className="gap-1">
        {loading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Zap className="h-3 w-3" />
        )}
        Release Now
      </Button>
      {error && <p className="text-xs text-feedback-danger dark:text-red-600">{error}</p>}
    </div>
  )
}

export default function AdminOrderDetailPage() {
  const params = useParams();
  const orderId = params.id as string;
  return <AdminOrderDetail key={orderId} orderId={orderId} />;
}

function AdminOrderDetail({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [shipment, setShipment] = useState<OrderDetailShipment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orderEvents, setOrderEvents] = useState<OrderEvent[]>([]);
  const [customerInfo, setCustomerInfo] = useState<CustomerInfo | null>(null);
  const [paymentClaimedByDiner, setPaymentClaimedByDiner] = useState<boolean | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const retryPaymentClaim = useRef<(() => void) | null>(null);

  useEffect(() => {
    const supabase = getBrowserClient();
    let active = true;
    let latestRequest = 0;
    let latestSuccess = 0;
    let latestFailure = 0;
    let inFlight = false;
    let refetchQueued = false;
    let refetchTimer: ReturnType<typeof setTimeout> | null = null;

    // One RPC returns the order, items with modifiers, events, latest shipment,
    // customer and the diner payment-claim flag, all under the caller's RLS.
    const fetchOrderDetail = async () => {
      const request = ++latestRequest;
      setClaimError(null);
      try {
        const { data, error: rpcError } = await supabase.rpc("get_order_detail", {
          p_order_id: orderId,
        });
        if (!active || request < latestSuccess) return;
        if (rpcError) {
          if (request >= latestFailure) {
            latestFailure = request;
            setError(rpcError.message);
            setPaymentClaimedByDiner(null);
            setClaimError("Unable to verify payment status. Actions are unavailable until verification succeeds.");
          }
          setLoading(false);
          return;
        }

        const payload = mapOrderDetailPayload(data);
        if (!payload) {
          if (request >= latestFailure) {
            latestFailure = request;
            setError("Order not found");
            setPaymentClaimedByDiner(null);
            setClaimError("Unable to verify payment status. Actions are unavailable until verification succeeds.");
          }
          setLoading(false);
          return;
        }

        latestSuccess = request;
        if (request > latestFailure) setError(null);
        setOrder(payload.order);
        setShipment(payload.shipment);
        setCustomerInfo(payload.customer);
        // The page only renders status transitions in its timeline.
        setOrderEvents(payload.events.filter((event) => event.event_type === "status_changed"));
        setPaymentClaimedByDiner(payload.payment_claimed_by_diner);
        setClaimError(null);
        setLoading(false);
      } catch (err) {
        if (!active || request < latestSuccess) return;
        if (request >= latestFailure) {
          latestFailure = request;
          setError(err instanceof Error ? err.message : "Unable to load order");
          setPaymentClaimedByDiner(null);
          setClaimError("Unable to verify payment status. Actions are unavailable until verification succeeds.");
        }
        setLoading(false);
      }
    };

    const runFetch = async () => {
      if (inFlight) {
        refetchQueued = true;
        return;
      }
      inFlight = true;
      try {
        await fetchOrderDetail();
      } finally {
        inFlight = false;
        if (active && refetchQueued) {
          refetchQueued = false;
          void runFetch();
        }
      }
    };

    // Realtime can emit order + shipment events in a burst; collapse them into
    // one RPC refresh.
    const scheduleRefetch = () => {
      if (refetchTimer) return;
      refetchTimer = setTimeout(() => {
        refetchTimer = null;
        void runFetch();
      }, 150);
    };

    retryPaymentClaim.current = () => void runFetch();

    void runFetch();

    const channel = supabase
      .channel(`admin-order-${orderId}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "orders", filter: `id=eq.${orderId}` },
        () => scheduleRefetch()
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "lalamove_shipments", filter: `order_id=eq.${orderId}` },
        () => scheduleRefetch()
      )
      .subscribe();

    return () => {
      active = false;
      retryPaymentClaim.current = null;
      if (refetchTimer) clearTimeout(refetchTimer);
      supabase.removeChannel(channel);
    };
  }, [orderId]);

  // Polling fallback: refresh the shipment row every 20s while delivery is
  // active. Realtime is the primary path; this covers missed events. Hidden
  // tabs do not poll and refresh once when they become visible again.
  useEffect(() => {
    const ACTIVE_DISPATCH = ['driver_pending', 'driver_assigned', 'in_transit'];
    if (!order || !shipment) return;
    if (isTerminalStatus(order.status)) return;
    if (!ACTIVE_DISPATCH.includes(shipment.dispatch_status)) return;

    const supabase = getBrowserClient();
    let active = true;
    let interval: ReturnType<typeof setInterval> | null = null;

    const refreshShipment = async () => {
      const { data } = await supabase
        .from('lalamove_shipments')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (active && data) setShipment(data);
    };

    const startPolling = () => {
      if (interval || !isPageVisible()) return;
      interval = setInterval(() => void refreshShipment(), 20000);
    };

    const stopPolling = () => {
      if (!interval) return;
      clearInterval(interval);
      interval = null;
    };

    const handleVisibilityChange = () => {
      if (isPageVisible()) {
        startPolling();
        void refreshShipment();
      } else {
        stopPolling();
      }
    };

    startPolling();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      active = false;
      stopPolling();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
    // Scalar deps only: including the full `order`/`shipment` objects would
    // re-create the interval on every poll write and reset the cadence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, order?.status, shipment?.dispatch_status]);

  const handlePrint = async (type: PrintJobType) => {
    const result = await printJobInBrowser(orderId, type);
    if (!result.ok) {
      useToastStore.getState().addToast({
        type: "error",
        title: "Print failed",
        description: result.error,
      });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[200px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (!order || order.id !== orderId) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardContent className="pt-6">
          <p className="text-feedback-danger dark:text-red-600 text-center">{error || "Order not found"}</p>
          <Button asChild className="mt-4">
            <Link href="/admin/orders">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Orders
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const statusConfig = STATUS_CONFIG[order.status] || STATUS_CONFIG.pending;
  const totalItems = order.order_items?.reduce((sum, item) => sum + item.quantity, 0) || 0;

  return (
    <div className="min-w-0 space-y-6 [overflow-wrap:anywhere]">
      {error && <p role="alert" className="text-feedback-danger dark:text-red-600">Could not refresh order: {error}</p>}
      {paymentClaimedByDiner === null && (
        <div role="alert" className="text-feedback-danger dark:text-red-600">
          <span>{claimError || 'Checking payment status. Actions are unavailable until verification completes.'}</span>
          {claimError && <Button type="button" variant="outline" onClick={() => retryPaymentClaim.current?.()}>Retry payment check</Button>}
        </div>
      )}
      <fieldset disabled={paymentClaimedByDiner === null} className="space-y-6 min-w-0">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-4">
        <Button variant="outline" size="sm" className="self-start max-md:h-10 md:self-center" asChild>
          <Link href="/admin/orders">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back
          </Link>
        </Button>
        <div className="min-w-0 md:flex-1">
          <h1 className="text-2xl font-bold">{getOrderDisplayCode(order)}</h1>
          <p className="text-xs text-muted-foreground font-mono mt-0.5">
            System ID: <span className="inline-block max-w-full align-top">{order.id}</span>
          </p>
          <ProviderBadges order={order} size="sm" className="mt-2" />
        </div>
        <div className="flex flex-wrap items-center gap-2 md:max-w-[45%] md:justify-end">
          <div className="inline-flex w-full md:w-auto" role="group" aria-label="Print actions">
            <Button
              variant="outline"
              size="sm"
              aria-label="Print order"
              onClick={() => void handlePrint('receipt')}
              className="rounded-r-none max-md:h-11 max-md:flex-1"
            >
              <Printer className="mr-2 h-4 w-4" />
              Print
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handlePrint('kitchen_docket')}
              className="-ml-px rounded-l-none max-md:h-11 max-md:flex-1"
            >
              Kitchen docket
            </Button>
          </div>
          <Badge className={statusConfig.color}>
            {statusConfig.label}
          </Badge>
          {SOURCE_CONFIG[order.source] && (
            <Badge className={SOURCE_CONFIG[order.source].color}>
              <span className="flex items-center gap-1">
                {SOURCE_CONFIG[order.source].icon}
                {SOURCE_CONFIG[order.source].label}
              </span>
            </Badge>
          )}
          {order.fulfillment_type === 'scheduled' && (
            <Badge variant="outline">Scheduled</Badge>
          )}
        </div>
      </div>

      {/* Delivery attention banner — surfaces driver-rejection and expiry
          terminal states from Lalamove. Webhook handler sets these on
          shipment.dispatch_status; orders.status stays untouched so the
          merchant can decide retry vs cancel. */}
      {shipment && (shipment.dispatch_status === 'manual_review' || shipment.dispatch_status === 'failed') && (
        <Card className="border-destructive bg-destructive/5">
          <CardContent className="pt-6">
            <div className="flex items-start gap-3">
              <div className="text-destructive mt-0.5">⚠</div>
              <div className="flex-1">
                <h3 className="font-semibold text-destructive">
                  {shipment.dispatch_status === 'manual_review'
                    ? 'Delivery flagged for manual review'
                    : 'Delivery failed'}
                </h3>
                <p className="text-sm mt-1">
                  {shipment.dispatch_status === 'manual_review'
                    ? 'Driver rejection limit reached — Lalamove could not assign a replacement driver. Choose: retry delivery, contact the customer, or cancel the order.'
                    : 'Order expired — no driver was assigned within the Lalamove expiry window. Choose: retry delivery, contact the customer, or cancel the order.'}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <PrintJobStatus orderId={orderId} canRetry={order.status !== 'cancelled'} />

      <GrabReadyStatus
        orderId={orderId}
        orderSource={order.source}
        orderStatus={order.status}
      />

      {/* Order Status Flow */}
      {order.status !== 'cancelled' && (
        <Card>
          <CardHeader>
            <CardTitle>Order Status Flow</CardTitle>
          </CardHeader>
          <CardContent>
            {(() => {
              // Build map of status -> reached timestamp from real events
              const statusReachedAt = new Map<string, string>();
              for (const event of orderEvents) {
                const newStatus = (event.new_value as Record<string, string> | null)?.status;
                if (newStatus && event.created_at) {
                  statusReachedAt.set(newStatus, event.created_at);
                }
              }
              // Infer pending from order creation time if there are later events
              if (orderEvents.length > 0 && !statusReachedAt.has('pending')) {
                const earliestEvent = orderEvents[0];
                if (earliestEvent.created_at) {
                  statusReachedAt.set('pending', order.created_at);
                }
              }
              // Current status is always reached (even if no event yet)
              if (!statusReachedAt.has(order.status)) {
                statusReachedAt.set(order.status, order.updated_at ?? order.created_at);
              }

              const currentStepIndex = getFlowStepIndex(order.status);

              return (
                <ol aria-label="Order status history" className="flex flex-col md:flex-row">
                  {ORDER_FLOW_STEPS.map((step, index) => {
                    const isReached = statusReachedAt.has(step.key);
                    const isCurrent = currentStepIndex === index;
                    const isLast = index === ORDER_FLOW_STEPS.length - 1;
                    const reachedAt = statusReachedAt.get(step.key);
                    return (
                      <li key={step.key} aria-current={isCurrent ? "step" : undefined} className="relative min-w-0 pb-3 last:pb-0 md:flex-1 md:pb-0">
                        <div className="flex flex-wrap items-center gap-x-3 md:flex-col md:px-1 md:text-center">
                          <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 border-2 transition-colors ${
                            isReached
                              ? 'bg-primary border-primary text-primary-foreground'
                              : isCurrent
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border bg-muted text-muted-foreground'
                          }`}>
                            {isReached ? (
                              <CheckCircle className="h-4 w-4" />
                            ) : (
                              <span className="text-xs font-medium">{index + 1}</span>
                            )}
                          </div>
                          <p className={`text-sm font-medium md:mt-1.5 md:text-xs ${
                            isCurrent ? 'text-primary' : isReached ? 'text-foreground' : 'text-muted-foreground'
                          }`}>
                            {step.label}
                          </p>
                          {reachedAt && (
                            <p className="text-xs text-muted-foreground max-md:ml-auto md:mt-0.5">
                              {format(new Date(reachedAt), 'MMM d, h:mm a')}
                            </p>
                          )}
                        </div>
                        {!isLast && (
                          <div className={`absolute left-[15px] top-8 bottom-0 w-0.5 md:left-[calc(50%+1rem)] md:top-[15px] md:h-0.5 md:w-[calc(100%-2rem)] ${
                            currentStepIndex > index ? 'bg-primary' : 'bg-border'
                          }`} />
                        )}
                      </li>
                    );
                  })}
                </ol>
              );
            })()}
          </CardContent>
        </Card>
      )}
      {order.status === 'cancelled' && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="pt-4">
            <p className="font-medium text-red-700">This order has been cancelled.</p>
            {orderEvents.length > 0 && (
              <div className="mt-3 space-y-1">
                {orderEvents.map((event) => {
                  const oldStatus = (event.old_value as Record<string, string> | null)?.status;
                  const newStatus = (event.new_value as Record<string, string> | null)?.status;
                  return (
                    <p key={event.id} className="text-xs text-muted-foreground">
                      {oldStatus ? `${STATUS_CONFIG[oldStatus]?.label ?? oldStatus} → ` : ''}
                      {newStatus ? STATUS_CONFIG[newStatus]?.label ?? newStatus : ''}
                      {' '}at {format(new Date(event.created_at), 'MMM d, h:mm a')}
                    </p>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {order.source === 'grabfood' && (
        <GrabDeliveryStatusCard orderId={order.id} terminal={isTerminalStatus(order.status)} />
      )}

      {order.fulfillment_type === 'scheduled' && order.scheduled_for && (
        <Card>
          <CardContent className="pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm text-muted-foreground">
                  {order.delivery_type === 'dine_in'
                    ? 'Dine-in'
                    : order.delivery_type === 'self_pickup'
                      ? 'Pickup'
                      : 'Delivery'}{' '}
                  scheduled for
                </p>
                <p className="font-semibold">
                  {format(new Date(order.scheduled_for), "MMMM d, yyyy 'at' h:mm a")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {order.dispatch_status && (
                  <Badge variant={order.dispatch_status === 'failed' ? 'destructive' : 'secondary'}>
                    Dispatch: {order.dispatch_status}
                  </Badge>
                )}
                {order.dispatch_status === 'queued' && order.delivery_type === 'delivery' && (
                  <ReleaseNowButton
                    orderId={order.id}
                    shipment={shipment}
                    onSuccess={() => {
                      setOrder(prev => prev ? { ...prev, dispatch_status: 'submitted' } : null)
                    }}
                  />
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {paymentClaimedByDiner && (
        <Card className="border-orange-200 bg-orange-50">
          <CardContent className="pt-4 flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-orange-800 dark:text-orange-600 mt-0.5 shrink-0" />
            <div>
              <p className="font-medium text-orange-800">
                Payment claimed by the diner — verify the transfer
              </p>
              <p className="text-sm text-orange-700">
                This order was marked paid from the diner&apos;s own phone (table
                QR). The server never saw the bank transfer, so check the
                account before handing the food over.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {order.status === 'pending' &&
        (order.delivery_type === 'dine_in' || order.source === 'counter') && (
        <Card className="border-yellow-200 bg-yellow-50">
          <CardContent className="pt-4 flex items-start gap-3">
            <Clock className="h-5 w-5 text-feedback-warning dark:text-yellow-600 mt-0.5 shrink-0" />
            <div>
              <p className="font-medium text-yellow-800">Awaiting payment at the counter</p>
              <p className="text-sm text-yellow-700">
                {order.source === 'counter'
                  ? `This ${order.delivery_type === 'dine_in' ? 'dine-in' : 'take-away'} order is not paid yet and is already with the kitchen. Collect cash or Company QR in the POS ${order.delivery_type === 'dine_in' ? 'table board' : 'Unpaid take-away list'} to mark it paid.`
                  : 'This dine-in order came from the table QR. The kitchen already sees it; collect cash or Company QR in the POS table board to mark it paid.'}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {order.status === 'pending' &&
        order.delivery_type !== 'dine_in' &&
        order.source !== 'counter' && (
        <Card className="border-yellow-200 bg-yellow-50">
          <CardContent className="pt-4 flex items-start gap-3">
            <Clock className="h-5 w-5 text-feedback-warning dark:text-yellow-600 mt-0.5 shrink-0" />
            <div>
              <p className="font-medium text-yellow-800">Awaiting payment confirmation</p>
              <p className="text-sm text-yellow-700">
                This order is pending Stripe payment. It will appear in the merchant app once the payment webhook confirms the transaction. If the customer has already paid, check the Stripe webhook endpoint configuration or try refreshing this page.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <StatusTransitionButtons
        orderId={order.id}
        currentStatus={order.status}
        isGrabFood={order.source === "grabfood"}
        source={order.source}
        deliveryType={order.delivery_type}
        kitchenStatus={order.kitchen_status}
        onStatusUpdate={(newStatus) => setOrder(prev => prev ? { ...prev, status: newStatus } : null)}
      />

      {/* Bulk Order Review */}
      {order.order_kind === 'bulk' && (
        <BulkOrderReview
          orderId={order.id}
          approvalStatus={order.approval_status}
          orderStatus={order.status}
          subtotalCents={order.total_cents}
          bulkCompanyName={order.bulk_company_name}
          bulkRequestedDate={order.bulk_requested_date}
          bulkBudgetCents={order.bulk_budget_cents}
          bulkInvoiceName={order.bulk_invoice_name}
          bulkContactPhone={order.bulk_contact_phone}
          bulkSpecialNotes={order.bulk_special_notes}
          bulkDropoffInstructions={order.bulk_dropoff_instructions}
          reviewNotes={order.review_notes}
          approvedTotalCents={order.approved_total_cents}
          onStatusUpdate={(status, approvedTotal, notes) => {
            setOrder(prev => prev ? {
              ...prev,
              approval_status: status,
              approved_total_cents: approvedTotal ?? prev.approved_total_cents,
              review_notes: notes ?? prev.review_notes,
            } : null)
          }}
        />
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {/* Order Items */}
        <Card>
          <CardHeader>
            <CardTitle>Order Items ({totalItems})</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {order.order_items?.map((item) => (
                <div key={item.id} className="border-b pb-4 last:border-0">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      {item.image_url ? (
                        <Image
                          src={item.image_url}
                          alt={item.menu_item_name}
                          width={48}
                          height={48}
                          sizes="48px"
                          className="w-12 h-12 rounded-lg object-cover flex-shrink-0"
                        />
                      ) : (
                        <div className="w-12 h-12 bg-muted rounded-lg hidden sm:flex items-center justify-center text-xs font-medium flex-shrink-0">
                          {item.quantity}x
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-medium">
                          {item.quantity}x {item.menu_item_name}
                        </p>
                        {item.order_item_modifiers?.length > 0 && (
                          <div className="mt-1 space-y-0.5">
                            {item.order_item_modifiers.map((m) => (
                              <p key={m.id} className="text-sm text-muted-foreground">
                                <span className="text-xs">+ </span>
                                {m.modifier_name}
                                {m.modifier_price_delta_cents > 0 && (
                                  <span className="text-xs ml-1">+ {formatPrice(m.modifier_price_delta_cents)}</span>
                                )}
                              </p>
                            ))}
                          </div>
                        )}
                        <OrderItemNotes notes={item.notes} />
                      </div>
                    </div>
                    <p className="font-medium flex-shrink-0 text-right">
                      {formatPrice(item.line_total_cents)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-between pt-4 font-semibold">
              <span>Subtotal</span>
              <span>{formatPrice(orderSubtotalCents(order))}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Delivery Fee</span>
              <span>{formatPrice(order.delivery_fee_cents)}</span>
            </div>
            <div className="flex justify-between pt-2 text-lg font-bold">
              <span>Total</span>
              <span>{formatPrice(orderTotalCents(order))}</span>
            </div>
          </CardContent>
        </Card>

        {/* Customer & Delivery Info */}
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Customer Information</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-muted-foreground" />
                <span>{order.customer_name || "Guest Customer"}</span>
              </div>
              {order.customer_phone && (
                <div className="flex items-center gap-2">
                  <Phone className="h-4 w-4 text-muted-foreground" />
                  <a
                    href={`tel:${order.customer_phone}`}
                    className="text-primary hover:underline"
                  >
                    {order.customer_phone}
                  </a>
                </div>
              )}
              {customerInfo?.telegram_id && (
                <div className="flex items-center gap-2">
                  <MessageCircle className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">Telegram ID: {customerInfo.telegram_id}</span>
                </div>
              )}
              {customerInfo?.whatsapp_id && (
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">WhatsApp ID: {customerInfo.whatsapp_id}</span>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                {order.delivery_type === 'dine_in'
                  ? 'Dine In'
                  : order.delivery_type === 'self_pickup'
                    ? 'Pickup'
                    : 'Delivery'}{' '}
                {order.delivery_type === 'dine_in' ? '' : 'Address'}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {order.delivery_type === 'dine_in' ? (
                <p className="text-muted-foreground">
                  Table {order.table_label ?? '—'}
                  {order.pax != null ? ` · ${order.pax} pax` : ''}
                </p>
              ) : order.delivery_type === 'self_pickup' ? (
                <p className="text-muted-foreground">Customer will pick up from store</p>
              ) : (
                <div className="flex items-start gap-2">
                  <MapPin className="h-4 w-4 text-muted-foreground mt-1" />
                  <span>{getAddressString(order.delivery_address_json)}</span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Shipment Details */}
          {shipment && (
            <Card>
              <CardHeader>
                <CardTitle>Shipment Details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div><strong>Status:</strong> <Badge variant={
                  shipment.dispatch_status === 'delivered' ? 'default' :
                  shipment.dispatch_status === 'failed' || shipment.dispatch_status === 'cancelled' ? 'destructive' : 'secondary'
                }>{shipment.dispatch_status}</Badge></div>
                <p><strong>Service:</strong> {shipment.service_type}</p>
                {shipment.lalamove_order_id && (
                  <p><strong>Lalamove ID:</strong> {shipment.lalamove_order_id}</p>
                )}
                {shipment.quoted_fee_cents != null && (
                  <p><strong>Quoted Fee:</strong> {formatPrice(shipment.quoted_fee_cents)}</p>
                )}
                {shipment.actual_fee_cents != null && shipment.actual_fee_cents !== shipment.quoted_fee_cents && (
                  <p><strong>Actual Fee:</strong> {formatPrice(shipment.actual_fee_cents)}</p>
                )}
                {shipment.share_link && (
                  <p>
                    <a href={shipment.share_link} target="_blank" rel="noopener noreferrer" className="text-primary text-sm">
                      Track Delivery →
                    </a>
                  </p>
                )}
                {shipment.driver_name && (
                  <p><strong>Driver:</strong> {shipment.driver_name} {shipment.driver_plate ? `(${shipment.driver_plate})` : ''}</p>
                )}
                {shipment.driver_phone && (
                  <p>
                    <strong>Phone:</strong>{' '}
                    <a href={`tel:${shipment.driver_phone}`} className="text-primary">{shipment.driver_phone}</a>
                  </p>
                )}
              </CardContent>
            </Card>
          )}

          {(shipment?.driver_name || order.driver_name || shipment?.lalamove_order_id) && (
            <>
              <AdminDriverTrackingCard
                orderId={order.id}
                driver_name={shipment?.driver_name ?? order.driver_name ?? null}
                driver_phone={shipment?.driver_phone ?? order.driver_phone ?? null}
                driver_plate_number={shipment?.driver_plate ?? order.driver_plate_number ?? null}
                driver_photo_url={shipment?.driver_photo_url ?? null}
                driver_location_updated_at={shipment?.driver_location_updated_at ?? null}
                canRefresh={
                  Boolean(shipment?.lalamove_order_id) &&
                  !isTerminalStatus(order.status)
                }
                onRefreshSuccess={(driver) => {
                  setShipment((prev) =>
                    prev
                      ? {
                          ...prev,
                          driver_name: driver.name ?? prev.driver_name,
                          driver_phone: driver.phone ?? prev.driver_phone,
                          driver_plate: driver.plateNumber ?? prev.driver_plate,
                          driver_photo_url: driver.photo ?? prev.driver_photo_url,
                          driver_latitude: driver.coordinates
                            ? parseFloat(driver.coordinates.lat)
                            : prev.driver_latitude,
                          driver_longitude: driver.coordinates
                            ? parseFloat(driver.coordinates.lng)
                            : prev.driver_longitude,
                          driver_location_updated_at:
                            driver.coordinates?.updatedAt ?? prev.driver_location_updated_at,
                        }
                      : prev,
                  );
                }}
              />
              {order.delivery_type === 'delivery' && (
                <DeliveryMap
                  driverLatitude={shipment?.driver_latitude ?? null}
                  driverLongitude={shipment?.driver_longitude ?? null}
                  deliveryLatitude={
                    order.delivery_address_json
                      ? ((order.delivery_address_json as Record<string, number>).latitude ?? null)
                      : null
                  }
                  deliveryLongitude={
                    order.delivery_address_json
                      ? ((order.delivery_address_json as Record<string, number>).longitude ?? null)
                      : null
                  }
                  driverName={shipment?.driver_name ?? order.driver_name ?? null}
                  orderStatus={order.status}
                  deliveryType={order.delivery_type}
                  driverLocationUpdatedAt={shipment?.driver_location_updated_at ?? null}
                />
              )}
            </>
          )}
        </div>
      </div>
      </fieldset>
    </div>
  );
}
