'use client';

import type { Question } from '@/lib/core/types';
import { STRINGS } from '@/lib/i18n/strings';
import { AlertSvg, VolumeSvg } from '@/components/Icons';

export interface AmberQuestionProps {
  question: Question;
  onReplay: () => void;
}

export function AmberQuestion({ question, onReplay }: AmberQuestionProps) {
  return (
    <section
      aria-live="polite"
      className="flex w-full items-start justify-between gap-3 rounded-xl border-2 border-[#7A4100] bg-[#FFC53D] p-4 text-[#7A4100] shadow-sm"
    >
      <div className="flex-1">
        <p className="inline-flex items-center gap-1.5 text-sm font-extrabold uppercase tracking-normal text-[#7A4100]">
          <AlertSvg className="h-4 w-4 shrink-0" />
          <span>{STRINGS.ask.title}</span>
        </p>
        <p
          data-testid="amber-question-text"
          className="mt-1 text-[22px] font-extrabold leading-snug text-[#7A4100]"
        >
          {question.display}
        </p>
      </div>
      <button
        type="button"
        onClick={onReplay}
        aria-label={STRINGS.slip.replayCheck}
        className="flex min-h-[56px] min-w-[56px] shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-[#7A4100] bg-white text-[#7A4100] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#7A4100]/30 active:opacity-85"
      >
        <VolumeSvg className="h-6 w-6" />
      </button>
    </section>
  );
}
