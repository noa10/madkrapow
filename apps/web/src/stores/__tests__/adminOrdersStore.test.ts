import { beforeEach, describe, expect, it } from 'vitest';
import { useAdminOrdersStore } from '@/stores/adminOrdersStore';
import { ORDER_TABS, type Order } from '@/types/orders';

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    display_code: 'MK-1',
    status: 'preparing',
    total_cents: 1250,
    delivery_fee_cents: 500,
    created_at: '2026-10-14T10:00:00.000Z',
    delivery_address_json: null,
    customer_phone: '60123456789',
    customer_name: 'Customer',
    delivery_type: 'delivery',
    fulfillment_type: 'asap',
    dispatch_status: null,
    scheduled_for: null,
    order_kind: 'standard',
    approval_status: 'approved',
    bulk_company_name: null,
    item_count: 1,
    source: 'web',
    customer_id: null,
    stripe_payment_intent_id: null,
    stripe_session_id: null,
    billplz_bill_id: null,
    lalamove_order_id: null,
    lalamove_quote_id: null,
    driver_name: null,
    driver_phone: null,
    ...overrides,
  };
}

function resetCaches(ordersByTab: Partial<Record<(typeof ORDER_TABS)[number], Order[]>> = {}) {
  const caches = Object.fromEntries(
    ORDER_TABS.map((tab) => [
      tab,
      {
        orders: ordersByTab[tab] ?? [],
        hasLoaded: true,
        isLoading: false,
        error: null,
        lastFetchedAt: 0,
        refetchTrigger: 0,
      },
    ])
  );
  useAdminOrdersStore.setState({ caches: caches as never });
}

describe('adminOrdersStore.applyOrderStatus', () => {
  beforeEach(() => resetCaches());

  it('patches the status in every tab that holds the order', () => {
    resetCaches({
      preparing: [makeOrder({ id: 'a' })],
      ready: [makeOrder({ id: 'a' })],
      history: [makeOrder({ id: 'other' })],
    });

    useAdminOrdersStore.getState().applyOrderStatus('a', 'ready');

    const { caches } = useAdminOrdersStore.getState();
    expect(caches.preparing.orders[0].status).toBe('ready');
    expect(caches.ready.orders[0].status).toBe('ready');
    // Unrelated rows are untouched.
    expect(caches.history.orders[0].status).toBe('preparing');
  });

  it('keeps the identity of untouched tabs and rows', () => {
    const untouched = makeOrder({ id: 'other' });
    resetCaches({ preparing: [makeOrder({ id: 'a' }), untouched], ready: [] });
    const before = useAdminOrdersStore.getState().caches;

    useAdminOrdersStore.getState().applyOrderStatus('a', 'ready');

    const after = useAdminOrdersStore.getState().caches;
    expect(after.ready).toBe(before.ready);
    expect(after.preparing.orders[1]).toBe(untouched);
  });

  it('does nothing when the status is already the saved one', () => {
    resetCaches({ preparing: [makeOrder({ id: 'a', status: 'ready' })] });
    const before = useAdminOrdersStore.getState().caches;

    useAdminOrdersStore.getState().applyOrderStatus('a', 'ready');

    expect(useAdminOrdersStore.getState().caches).toBe(before);
  });

  it('does nothing when no cached tab holds the order', () => {
    resetCaches({ preparing: [makeOrder({ id: 'a' })] });
    const before = useAdminOrdersStore.getState().caches;

    useAdminOrdersStore.getState().applyOrderStatus('missing', 'ready');

    expect(useAdminOrdersStore.getState().caches).toBe(before);
  });
});

describe('adminOrdersStore.invalidateAllTabs', () => {
  beforeEach(() => resetCaches());

  it('bumps the refetch trigger of every tab', () => {
    useAdminOrdersStore.getState().invalidateAllTabs();

    const { caches } = useAdminOrdersStore.getState();
    for (const tab of ORDER_TABS) {
      expect(caches[tab].refetchTrigger).toBe(1);
      expect(caches[tab].lastFetchedAt).toBe(0);
    }
  });
});

describe('adminOrdersStore.setTabOrders', () => {
  it('marks the tab as loaded, even when the result is empty', () => {
    resetCaches();
    useAdminOrdersStore.setState({
      caches: {
        ...useAdminOrdersStore.getState().caches,
        preparing: {
          ...useAdminOrdersStore.getState().caches.preparing,
          hasLoaded: false,
        },
      },
    });

    useAdminOrdersStore.getState().setTabOrders('preparing', []);

    expect(useAdminOrdersStore.getState().caches.preparing.hasLoaded).toBe(true);
  });
});
