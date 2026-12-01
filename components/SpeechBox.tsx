'use client';

import { useEffect, useRef } from 'react';
import { STRINGS } from '@/lib/i18n/strings';
import { MicSvg, SendSvg } from '@/components/Icons';

export interface SpeechBoxProps {
  value: string;
  flowPendingSubmit: boolean;
  attachTextarea: (el: HTMLTextAreaElement | null) => () => void;
  onCancelPending: () => void;
  onSubmitNow: () => void;
  onSwitchToMic?: () => void;
  onKeyboardEdit?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
}

export function SpeechBox({
  value,
  flowPendingSubmit,
  attachTextarea,
  onCancelPending,
  onSubmitNow,
  onSwitchToMic,
  onKeyboardEdit,
  autoFocus = true,
  placeholder,
}: SpeechBoxProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    const detach = attachTextarea(el);
    if (el && autoFocus) {
      try {
        el.focus();
      } catch {
        // ignore focus errors
      }
    }
    return detach;
  }, [attachTextarea, autoFocus]);

  useEffect(() => {
    const el = ref.current;
    if (el && el.value !== value) {
      el.value = value;
    }
  }, [value]);

  const hasText = value.trim().length > 0;

  return (
    <div className="flex w-full flex-col gap-2.5 rounded-xl border-2 border-[#14329E] bg-white p-3 shadow-sm">
      {flowPendingSubmit ? (
        <div
          role="status"
          aria-live="polite"
          className="flex h-[60px] items-center justify-between gap-2 rounded-lg border-2 border-[#14329E] bg-[#FFF2A8] px-3"
        >
          <label className="sr-only" htmlFor="flow-speech-box">
            {STRINGS.listening.flowHeading}
          </label>
          <span className="text-base font-bold text-[#14329E]">
            {STRINGS.voice.flowSending}
          </span>
          <button
            type="button"
            onClick={onCancelPending}
            className="flex min-h-[56px] min-w-[88px] items-center justify-center rounded-lg bg-[#B3121F] px-4 text-base font-bold text-white active:opacity-90"
          >
            {STRINGS.voice.flowCancel}
          </button>
        </div>
      ) : (
        <div className="flex h-[60px] items-center justify-between gap-2 rounded-lg border-2 border-transparent px-1">
          <label className="text-sm font-bold text-[#14329E]" htmlFor="flow-speech-box">
            {STRINGS.listening.flowHeading}
          </label>
        </div>
      )}

      <textarea
        id="flow-speech-box"
        ref={ref}
        rows={2}
        defaultValue={value}
        onKeyDown={(e) => {
          const isDeleteOnEmpty =
            (e.key === 'Backspace' || e.key === 'Delete') &&
            e.currentTarget.value.length === 0;
          if (
            onKeyboardEdit &&
            !isDeleteOnEmpty &&
            !e.nativeEvent?.isComposing &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            (e.key === 'Backspace' ||
              e.key === 'Delete' ||
              (e.key.length === 1 && e.key !== 'Process'))
          ) {
            onKeyboardEdit();
          }
        }}
        placeholder={placeholder ?? STRINGS.listening.flowPlaceholder}
        className="w-full resize-none rounded-lg border-2 border-[#9AA3B5] bg-[#EEF1F7] p-3 text-[18px] font-medium leading-snug text-[#14329E] placeholder:text-[#14329E] focus:border-[#14329E] focus:outline-none"
      />

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!hasText}
          onClick={onSubmitNow}
          className="flex min-h-[56px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0B7A4B] px-4 text-[18px] font-bold text-white shadow-sm transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#0B7A4B]/30 disabled:cursor-not-allowed disabled:opacity-50 active:opacity-90"
        >
          <SendSvg className="h-5 w-5 shrink-0" />
          <span>{STRINGS.listening.flowSubmitNow}</span>
        </button>

        {onSwitchToMic ? (
          <button
            type="button"
            onClick={onSwitchToMic}
            className="flex min-h-[56px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-[#14329E] bg-[#EEF1F7] px-4 text-base font-bold text-[#14329E] transition-colors hover:bg-[#FFF2A8] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#14329E]/25 active:opacity-90"
          >
            <MicSvg className="h-5 w-5 shrink-0" />
            <span>{STRINGS.home.micSwitchVoice}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
