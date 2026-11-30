'use client';

import { STRINGS } from '@/lib/i18n/strings';

export interface TranscriptHighlightProps {
  text: string;
  placeholder?: string;
}

const NUMBER_TOKEN_REGEX = /(\d[\d,]*)/g;

export function TranscriptHighlight({ text, placeholder }: TranscriptHighlightProps) {
  if (!text.trim()) {
    return (
      <p className="text-[20px] font-medium leading-relaxed text-[#14329E]">
        {placeholder ?? STRINGS.listening.placeholderLive}
      </p>
    );
  }

  const parts = text.split(NUMBER_TOKEN_REGEX);

  return (
    <p
      data-testid="live-transcript"
      className="text-[22px] font-bold leading-relaxed text-[#14329E]"
    >
      {parts.map((part, idx) => {
        if (/^\d[\d,]*$/.test(part)) {
          return (
            <mark
              key={`num-${idx}`}
              className="tabular-nums mx-0.5 inline-block rounded border-2 border-[#14329E] bg-[#FFF2A8] px-1.5 py-0.5 font-extrabold text-[#14329E]"
            >
              {part}
            </mark>
          );
        }
        return <span key={`txt-${idx}`}>{part}</span>;
      })}
    </p>
  );
}
