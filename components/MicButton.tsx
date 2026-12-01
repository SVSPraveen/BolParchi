'use client';

import type { PointerEvent } from 'react';
import { STRINGS } from '@/lib/i18n/strings';

export type MicButtonVisualMode = 'idle' | 'listening' | 'locked-toggle' | 'disabled';

export interface MicButtonProps {
  mode: MicButtonVisualMode;
  micLevel?: number;
  label?: string;
  size?: 'default' | 'compact';
  onPointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp?: (e: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel?: (e: PointerEvent<HTMLButtonElement>) => void;
  onClick?: () => void;
}

export function MicButton({
  mode,
  micLevel = 0,
  label,
  size = 'default',
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onClick,
}: MicButtonProps) {
  const isListening = mode === 'listening' || mode === 'locked-toggle';
  const isDisabled = mode === 'disabled';
  const ringScale = isListening ? 1 + Math.min(0.28, Math.max(0.06, micLevel * 0.45)) : 1;
  const isCompact = size === 'compact';

  const buttonColor = isDisabled
    ? 'bg-[#9AA3B5] text-[#14329E] opacity-70 cursor-not-allowed'
    : isListening
      ? 'bg-[#B3121F] text-white ring-4 ring-[#B3121F]/25 cursor-pointer'
      : 'bg-[#14329E] text-white hover:bg-[#10287F] cursor-pointer';

  const ariaLabel = label ?? STRINGS.mic.hint;

  return (
    <div className="relative inline-flex items-center justify-center">
      {isListening ? (
        <>
          <span
            aria-hidden="true"
            className={`mic-breath-ring pointer-events-none absolute rounded-full bg-[#B3121F] ${
              isCompact ? 'h-[98px] w-[98px]' : 'h-[126px] w-[126px]'
            }`}
          />
          <span
            aria-hidden="true"
            style={{ transform: `scale(${ringScale})` }}
            className={`pointer-events-none absolute rounded-full border-4 border-[#B3121F] opacity-40 transition-transform duration-150 ${
              isCompact ? 'h-[88px] w-[88px]' : 'h-[112px] w-[112px]'
            }`}
          />
        </>
      ) : null}
      <button
        type="button"
        disabled={isDisabled}
        aria-label={ariaLabel}
        aria-pressed={isListening}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={onClick}
        className={`relative flex min-h-[56px] min-w-[56px] select-none flex-col items-center justify-center rounded-full shadow-lg transition-all duration-150 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/35 active:scale-95 ${
          isCompact ? 'h-[80px] w-[80px]' : 'h-[104px] w-[104px]'
        } ${buttonColor}`}
      >
        {isListening ? (
          <span
            aria-hidden="true"
            className={`rounded-md bg-white shadow-sm ${
              isCompact ? 'h-6 w-6' : 'h-7 w-7'
            }`}
          />
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            className={`fill-current ${isCompact ? 'h-8 w-8' : 'h-10 w-10'}`}
          >
            <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a1 1 0 1 1 2 0 7 7 0 0 1-6 6.92V20h3a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h3v-2.08A7 7 0 0 1 5 11a1 1 0 1 1 2 0 5 5 0 1 0 10 0Z" />
          </svg>
        )}
      </button>
    </div>
  );
}
