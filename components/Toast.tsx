'use client';

import Link from 'next/link';
import { STRINGS } from '@/lib/i18n/strings';
import { AlertSvg, CheckSvg } from '@/components/Icons';

export interface ToastProps {
  message: string | null;
  tone?: 'info' | 'success' | 'error';
  onDismiss?: () => void;
  actionHref?: string;
  actionLabel?: string;
}

export function Toast({
  message,
  tone = 'info',
  onDismiss,
  actionHref,
  actionLabel,
}: ToastProps) {
  if (!message) return null;

  const palette =
    tone === 'error'
      ? 'border-[#B3121F] bg-[#FFF2A8] text-[#B3121F]'
      : tone === 'success'
        ? 'border-[#0B7A4B] bg-[#0B7A4B] text-white'
        : 'border-[#14329E] bg-white text-[#14329E]';

  const iconNode =
    tone === 'error' ? (
      <AlertSvg className="h-5 w-5 shrink-0" />
    ) : tone === 'success' ? (
      <CheckSvg className="h-5 w-5 shrink-0" />
    ) : (
      <span
        aria-hidden="true"
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-current text-sm font-extrabold leading-none"
      >
        i
      </span>
    );

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex min-h-[56px] w-full flex-wrap items-center justify-between gap-2 rounded-xl border-2 px-4 py-2 text-base font-bold shadow-sm ${palette}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {iconNode}
        <span className="break-words">{message}</span>
      </div>
      {actionHref && actionLabel ? (
        <Link
          href={actionHref}
          className="flex min-h-[56px] shrink-0 items-center justify-center rounded-lg px-3 text-sm font-extrabold underline"
        >
          {actionLabel}
        </Link>
      ) : null}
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
