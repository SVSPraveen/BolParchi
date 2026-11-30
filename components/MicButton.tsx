'use client';

import type { PointerEvent } from 'react';
import { STRINGS } from '@/lib/i18n/strings';

export type MicButtonVisualMode = 'idle' | 'listening' | 'locked-toggle' | 'disabled';

export interface MicButtonProps {
  mode: MicButtonVisualMode;
  micLevel?: number;
  label?: string;
  onPointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp?: (e: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel?: (e: PointerEvent<HTMLButtonElement>) => void;
  onClick?: () => void;
}

export function MicButton({
  mode,
  micLevel = 0,
  label,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onClick,
}: MicButtonProps) {
  const isListening = mode === 'listening' || mode === 'locked-toggle';
  const isDisabled = mode === 'disabled';
  const ringScale = isListening ? 1 + Math.min(0.28, Math.max(0.06, micLevel * 0.45)) : 1;

  const buttonColor = isDisabled
    ? 'bg-[#9AA3B5] text-[#14329E] opacity-70 cursor-not-allowed'
    : isListening
      ? 'bg-[#B3121F] text-white'
      : 'bg-[#14329E] text-white';

  const ariaLabel = label ?? STRINGS.mic.hint;

  return (
    <div className="relative inline-flex items-center justify-center">
      {isListening ? (
        <span
          aria-hidden="true"
          style={{ transform: `scale(${ringScale})` }}
          className="pointer-events-none absolute h-[112px] w-[112px] rounded-full border-4 border-[#B3121F] opacity-35 transition-transform duration-100"
        />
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
        className={`relative flex h-[104px] w-[104px] min-h-[56px] min-w-[56px] select-none flex-col items-center justify-center rounded-full shadow-md transition-transform active:scale-95 ${buttonColor}`}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-10 w-10 fill-current"
        >
          <path d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a1 1 0 1 1 2 0 7 7 0 0 1-6 6.92V20h3a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h3v-2.08A7 7 0 0 1 5 11a1 1 0 1 1 2 0 5 5 0 1 0 10 0Z" />
        </svg>
      </button>
    </div>
  );
}
