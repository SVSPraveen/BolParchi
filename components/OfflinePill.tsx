'use client';

import { STRINGS } from '@/lib/i18n/strings';
import { AlertSvg } from '@/components/Icons';

export interface OfflinePillProps {
  isOnline: boolean;
}

export function OfflinePill({ isOnline }: OfflinePillProps) {
  if (isOnline) return null;

  return (
    <span
      role="status"
      aria-live="polite"
      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border-2 border-[#7A4100] bg-[#FFC53D] px-3 py-1 text-sm font-bold text-[#7A4100]"
    >
      <AlertSvg className="h-4 w-4 shrink-0" />
      <span>{STRINGS.offline.pill}</span>
    </span>
  );
}
