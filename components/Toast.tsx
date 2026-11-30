'use client';

import { STRINGS } from '@/lib/i18n/strings';

export interface ToastProps {
  message: string | null;
  tone?: 'info' | 'success' | 'error';
  onDismiss?: () => void;
}

export function Toast({ message, tone = 'info', onDismiss }: ToastProps) {
  if (!message) return null;

  const palette =
    tone === 'error'
      ? 'border-[#B3121F] bg-[#FFF2A8] text-[#B3121F]'
      : tone === 'success'
        ? 'border-[#0B7A4B] bg-[#0B7A4B] text-white'
        : 'border-[#14329E] bg-white text-[#14329E]';

  const icon = tone === 'error' ? '⚠' : tone === 'success' ? '✓' : 'ℹ';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border-2 px-4 py-2 text-base font-bold shadow-sm ${palette}`}
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="text-[20px] leading-none">
          {icon}
        </span>
        <span>{message}</span>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="flex min-h-[56px] min-w-[56px] items-center justify-center rounded-lg px-3 text-sm font-bold underline"
        >
          {STRINGS.slip.dismissToast}
        </button>
      ) : null}
    </div>
  );
}
