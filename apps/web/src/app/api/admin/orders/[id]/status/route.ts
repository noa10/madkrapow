import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/admin/require-role';
import {
  ADMIN_VALID_TRANSITIONS,
  isAutoCompletedCounterPickup,
  isCounterPickup,
  isStaffCompletedPickup,
} from '@/lib/orders/status';
import { beginGrabOrderReady, sendGrabOrderReadyAck } from '@/lib/grabfood/order-actions';
import { scheduleAfterResponse } from '@/lib/grabfood/schedule';
import { getServiceClient } from '@/lib/supabase/server';
import { z } from 'zod';

const requestSchema = z.object({
  status: z.string(),
  alreadyMarkedReadyInGrab: z.boolean().optional(),
  request_id: z.string().uuid().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    // All staff roles may advance a ticket: the merchant app has always shown
    // these buttons to cashier/kitchen, and RLS `staff_all_orders` already
    // permits the write. The canonical transition map below is the real gate.
    // This is required for the dine-in flow to finish without an admin on
    // shift: settle (cashier) → preparing/ready (kitchen) → close table
    // (cashier).
    const guard = await requireRole(req, ['admin', 'manager', 'kitchen', 'cashier']);
    if ("error" in guard) {
      return guard.error;
    }

    const { user, supabase: db } = guard;

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON in request body' }, { status: 400 });
    }

    const validation = requestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: 'Invalid request', details: validation.error.flatten() }, { status: 400 });
    }

    const { status: newStatus } = validation.data;

    // Every staff role may move kitchen state (paid → preparing → ready), but
    // money-state and destructive transitions stay with admins/managers.
    const actorRole = user.app_metadata?.role as string | undefined;
    const isManagerial = actorRole === 'admin' || actorRole === 'manager';

    if (validation.data.alreadyMarkedReadyInGrab) {
      if (!isManagerial || !user.id) {
        return NextResponse.json({ error: 'Only an admin or manager can confirm Grab readiness.' }, { status: 403 });
      }
      if (newStatus !== 'ready') {
        return NextResponse.json({ error: 'Confirmation applies only to GrabFood orders marked ready.' }, { status: 400 });
      }

      // The RPC locks the order and claim, verifies source/status, promotes a
      // failed/uncertain claim, and writes the status plus audit row in one
      // transaction. The route must not pre-read or pre-write those tables:
      // doing so would reintroduce the non-atomic window this replaces.
      const { data, error } = await getServiceClient().rpc('confirm_grabfood_order_ready', {
        p_order_id: id,
        p_actor_id: user.id,
      });

      if (error) {
        console.error('[Status API] Grab confirmation RPC failed:', error);
        return NextResponse.json({ error: 'Could not record Grab ready confirmation.' }, { status: 503 });
      }

      const result = data as {
        ok?: boolean;
        code?: string;
        status?: string;
        changed?: boolean;
        duplicate?: boolean;
        previous_status?: string;
      } | null;

      if (result?.ok) {
        const duplicate = result.duplicate === true;
        return NextResponse.json({
          success: true,
          status: 'ready',
          changed: result.changed === true,
          duplicate,
          ...(duplicate ? { warning: 'Grab was already marked ready; no changes were needed.' } : {}),
        });
      }

      switch (result?.code) {
        case 'not_found':
          return NextResponse.json({ error: 'Order not found' }, { status: 404 });
        case 'not_grabfood':
          return NextResponse.json(
            { error: 'Confirmation applies only to GrabFood orders marked ready.' },
            { status: 400 }
          );
        case 'pending':
          return NextResponse.json(
            { error: 'Order must be paid before Grab can be told it is ready.' },
            { status: 409 }
          );
        case 'not_eligible':
          return NextResponse.json(
            { error: 'Order is not eligible for Grab ready confirmation.' },
            { status: 409 }
          );
        case 'in_progress':
          return NextResponse.json(
            { error: 'Grab ready notification is in progress or needs review.' },
            { status: 409 }
          );
        case 'actor_required':
          return NextResponse.json(
            { error: 'Only an admin or manager can confirm Grab readiness.' },
            { status: 403 }
          );
        default:
          console.error('[Status API] Unexpected Grab confirmation result:', result);
          return NextResponse.json({ error: 'Could not record Grab ready confirmation.' }, { status: 500 });
      }
    }

    const { data: order, error: fetchError } = await db
      .from('orders')
      .select('status, delivery_type, source, kitchen_status, order_number, bot_session_id, payment_method')
      .eq('id', id)
      .single();

    if (fetchError || !order) {
      if (fetchError) {
        console.error('[Status API] Order lookup failed:', fetchError);
      }
      return NextResponse.json(
        { error: fetchError ? 'Failed to load order' : 'Order not found' },
        { status: fetchError ? 500 : 404 }
      );
    }

    // A counter takeaway has no delivery provider to complete it later.
    // Marking it ready is the staff's final action for this POS order, so the
    // stored status is `delivered`.
    const savedStatus =
      newStatus === 'ready' && isCounterPickup(order.source, order.delivery_type)
        ? 'delivered'
        : newStatus;

    // A retry after a lost response — or a concurrent second tap — must be a
    // no-op success rather than an invalid-transition error. This check runs
    // before the Grab path so an already-ready Grab order is not re-notified.
    if (order.status === savedStatus) {
      return NextResponse.json({
        success: true,
        status: savedStatus,
        already: true,
      });
    }

    // A manual status write can leave an unpaid Stripe link open or skip
    // the payment ledger. Bot pickup is finalised by its verified gateway.
    const telegramPickup = order.source === 'telegram' && order.delivery_type === 'self_pickup' &&
      order.bot_session_id && order.payment_method === 'stripe';
    if (order.status === 'pending' && telegramPickup) {
      return NextResponse.json(
        { error: 'Await Stripe payment or cancel the unpaid checkout in the original order chat.' },
        { status: 409 }
      );
    }

    const isPosOrder =
      order.source === 'counter' || order.delivery_type === 'dine_in';

    // POS/table orders become paid only through the settle RPC, which writes
    // the payments row atomically. A bare status write here would produce a
    // paid order with no money record. For every other pending order, manual
    // payment stays managerial.
    if (newStatus === 'paid' && order.status === 'pending') {
      if (isPosOrder) {
        return NextResponse.json(
          {
            error:
              'Collect payment through the POS settle flow (it records a payments row).',
          },
          { status: 403 }
        );
      }
      if (!isManagerial) {
        return NextResponse.json(
          {
            error:
              'Only an admin or manager can mark an order paid manually. Use the POS to collect payment.',
          },
          { status: 403 }
        );
      }
    }
    // A cashier alone on shift must be able to clear an abandoned unpaid
    // ticket (diner left / mis-ordered / pay-later take-away never collected)
    // without waiting for a manager. The void is scoped to pending dine-in or
    // POS counter orders; everything else still needs a manager.
    const canVoidPendingPosOrder =
      actorRole === 'cashier' &&
      order.status === 'pending' &&
      (order.delivery_type === 'dine_in' || order.source === 'counter') &&
      newStatus === 'cancelled';
    if (!isManagerial && newStatus === 'cancelled' && !canVoidPendingPosOrder) {
      return NextResponse.json(
        { error: 'Only an admin or manager can cancel an order.' },
        { status: 403 }
      );
    }

    // A self-pickup order the store fulfils has no delivery provider to
    // complete it later, so staff finish it explicitly once the customer
    // collects. This also clears tickets already stranded in `ready`.
    // Aggregator pickups and deliveries keep their own callback flows.
    const completesStaffPickup =
      newStatus === 'delivered' &&
      order.status === 'ready' &&
      isStaffCompletedPickup(order.source, order.delivery_type);

    // These orders are `delivered` the moment they are paid, so the normal
    // cancellable statuses never apply. A mis-keyed take-away still has to be
    // voidable, so an admin or manager may cancel one (the role gate below
    // already blocks cashiers from cancelling anything not pending).
    const cancelsAutoCompletedPickup =
      newStatus === 'cancelled' &&
      isAutoCompletedCounterPickup(
        order.status,
        order.source,
        order.delivery_type,
        order.kitchen_status
      );

    const expectedNext = ADMIN_VALID_TRANSITIONS[order.status];
    if (
      !completesStaffPickup &&
      !cancelsAutoCompletedPickup &&
      (!expectedNext || !expectedNext.includes(newStatus))
    ) {
      return NextResponse.json(
        { error: `Invalid transition from '${order.status}' to '${newStatus}'. Expected one of: ${expectedNext?.join(', ') ?? 'none'}` },
        { status: 400 }
      );
    }

    // GrabFood orders commit the local ready state first, then notify Grab
    // after the response. The shared service owns the once-only rule and retry
    // safety, so a provider outage cannot leave the kitchen unable to advance
    // the ticket. The order detail page surfaces the claim state as a badge.
    if (newStatus === 'ready' && order.source === 'grabfood') {
      const begin = await beginGrabOrderReady(getServiceClient(), id);
      if (!begin.ok) {
        return NextResponse.json(
          { error: begin.error, uncertain: begin.uncertain, detail: begin.detail },
          { status: begin.status }
        );
      }

      if (begin.claimToken) {
        const claimToken = begin.claimToken;
        scheduleAfterResponse(async () => {
          const sent = await sendGrabOrderReadyAck(getServiceClient(), id, { claimToken });
          if (!sent.ok) {
            console.error('[Status API] Background Grab ready ack failed:', sent.error);
          }
        });
      }

      return NextResponse.json({
        success: true,
        status: 'ready',
        grabAck: begin.claimState ?? 'pending',
        ...(begin.warning ? { warning: begin.warning } : {}),
      });
    }

    const { data: updated, error: updateError } = await db
      .from('orders')
      .update({ status: savedStatus, updated_at: new Date().toISOString() })
      .eq('id', id)
      // Optimistic concurrency: a concurrent settle/void may have moved the
      // order since the read above. Never overwrite that state.
      .eq('status', order.status)
      .select('id');

    if (updateError) {
      console.error('[Status API] Order update failed:', updateError);
      return NextResponse.json({ error: 'Failed to update order' }, { status: 500 });
    }
    if (!updated || updated.length === 0) {
      // The compare-and-set lost the race. Re-read once: if a concurrent
      // request already moved the order to the target, this is a safe retry
      // and must not surface as a conflict.
      const { data: current, error: rereadError } = await db
        .from('orders')
        .select('status')
        .eq('id', id)
        .single();

      if (!rereadError && current?.status === savedStatus) {
        return NextResponse.json({
          success: true,
          status: savedStatus,
          already: true,
        });
      }

      return NextResponse.json(
        { error: 'Order state changed; refresh and retry.' },
        { status: 409 }
      );
    }

    await db.from('order_events').insert({
      order_id: id,
      event_type: 'status_changed',
      old_value: { status: order.status },
      new_value: {
        status: savedStatus,
        ...(validation.data.request_id
          ? { request_id: validation.data.request_id }
          : {}),
      },
      actor_id: user.id,
    });

    // Notify bot customers of status changes (best-effort). This is a second
    // DB read for non-bot orders and an outbound Telegram/WhatsApp call for bot
    // orders — up to a second of upstream latency. Run it after the response so
    // "Mark ready" returns as soon as the order row is written; the route
    // already reuses the order read above instead of querying it again.
    // A Telegram pickup's status notification is already queued by the database.
    if (!telegramPickup) scheduleAfterResponse(async () => {
      try {
        const { sendOrderStatusNotification } = await import('@/lib/bots/order-notifications')
        await sendOrderStatusNotification(id, savedStatus, {
          order_number: order.order_number,
          source: order.source,
        })
      } catch {
        // Notification failure must not break the order update
      }
    })

    return NextResponse.json({
      success: true,
      status: savedStatus,
    });
  } catch (error) {
    // Never echo an internal message to the client: it can carry SQL,
    // constraint names or connection details. The log keeps the full error.
    console.error('[Status API] Unexpected error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
