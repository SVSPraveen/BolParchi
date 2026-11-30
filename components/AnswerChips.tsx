'use client';

import { STRINGS } from '@/lib/i18n/strings';

export interface AnswerChipsProps {
  chips: string[];
  onSelect: (chipText: string) => void;
  onSkip?: () => void;
  showSkip?: boolean;
}

export function AnswerChips({
  chips,
  onSelect,
  onSkip,
  showSkip = false,
}: AnswerChipsProps) {
  if (chips.length === 0 && !showSkip) return null;

  return (
    <div className="flex flex-col gap-2">
      {chips.length > 0 ? (
        <p className="text-sm font-bold text-[#14329E]">
          {STRINGS.ask.tapOrSpeakHint}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2.5">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => onSelect(chip)}
            className="tabular-nums flex min-h-[56px] items-center justify-center rounded-full border-2 border-[#14329E] bg-white px-5 text-[20px] font-extrabold text-[#14329E] shadow-sm active:bg-[#FFF2A8]"
          >
            {chip}
          </button>
        ))}

        {showSkip && onSkip ? (
          <button
            type="button"
            onClick={onSkip}
            className="flex min-h-[56px] items-center justify-center rounded-full border-2 border-[#9AA3B5] bg-[#EEF1F7] px-5 text-base font-bold text-[#14329E] active:opacity-85"
          >
            {STRINGS.ask.chips.skip}
          </button>
        ) : null}
      </div>
    </div>
  );
}
