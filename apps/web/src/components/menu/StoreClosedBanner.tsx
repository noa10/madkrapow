'use client';

import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { OperatingHours, StoreStatus, isStoreOpen, formatNextOpenTime } from '@/lib/utils/operating-hours';

interface StoreClosedBannerProps {
  operatingHours: OperatingHours | null;
}

export function formatStoreClosedDetail(nextOpen: string | null): string {
  if (!nextOpen) {
    return 'You can still browse the menu. Checkout will be available when we open.';
  }

  const opens = nextOpen.startsWith('Today') || nextOpen.startsWith('Tomorrow')
    ? `${nextOpen.charAt(0).toLowerCase()}${nextOpen.slice(1)}`
    : nextOpen;

  return `Opens ${opens}. You can still browse the menu.`;
}

export function StoreClosedBanner({ operatingHours }: StoreClosedBannerProps) {
  const [storeStatus, setStoreStatus] = useState<StoreStatus>({ isOpen: true });

  useEffect(() => {
    if (!operatingHours) {
      setStoreStatus({ isOpen: true });
      return;
    }

    function checkStatus() {
      setStoreStatus(isStoreOpen(operatingHours!, new Date()));
    }

    checkStatus();
    const interval = setInterval(checkStatus, 60000);

    return () => clearInterval(interval);
  }, [operatingHours]);

  // A store that never configured hours stays open (fail-open, matching the
  // create route and the site default).
  if (!operatingHours || storeStatus.isOpen) {
    return null;
  }

  const nextOpen = storeStatus.nextOpen
    ? formatNextOpenTime(storeStatus.nextOpen)
    : null;
  const detail = formatStoreClosedDetail(nextOpen);

  return (
    <div className="px-4 py-2 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-[1280px] items-start gap-3 rounded-xl border border-sesame/40 bg-sesame/14 p-4">
        <Clock className="mt-0.5 h-5 w-5 flex-none text-sesame" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-sesame">Currently Closed</p>
          <p className="mt-0.5 text-[13px] leading-5 text-sesame/80">{detail}</p>
        </div>
      </div>
    </div>
  );
}
