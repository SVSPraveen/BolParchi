'use client';

import { STRINGS } from '@/lib/i18n/strings';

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
      <span aria-hidden="true">⚠</span>
      <span>{STRINGS.offline.pill}</span>
    </span>
  );
}
